using System.Reflection;
using Microsoft.Extensions.Configuration;
using Recur.Core;

// Recur.Jobs <command>
//   build    Monthly (1st of the month): schedules every recurring task to the end of the month 18 months out.
//   archive  Yearly (in January): moves due dates from past years into RecurTasksArchive.
//   remind   Daily (morning): pushes each person what's due today or overdue, if they have notifications on.
//   migrate  One-off: moves task rules to RecurTaskMaster and drops the "def|"/"occ|" key prefixes.
//   seed     Demo data: --phone 9845012345 [--board "Office compliance"] creates a board with sample tasks and members.
// Config, later wins: appsettings.json, user-secrets (shared with Recur.Web), environment
// (RecurStore, Storage__TableEndpoint, Recur__TimeZone, Push__Connection), --Key=value.

var command = args.FirstOrDefault(a => !a.StartsWith('-'))?.ToLowerInvariant();
var config = new ConfigurationBuilder()
    .SetBasePath(AppContext.BaseDirectory)
    .AddJsonFile("appsettings.json", optional: true)
    .AddUserSecrets(Assembly.GetExecutingAssembly(), optional: true)
    .AddEnvironmentVariables()
    .AddCommandLine(args.SkipWhile(a => !a.StartsWith('-')).ToArray(), new Dictionary<string, string> { ["--phone"] = "Phone", ["--board"] = "Board" })
    .Build();

var store = new RecurStore(StorageFactory.Tables(config["Storage:TableEndpoint"], config["RecurStore"]));
var clock = RecurClock.ForZone(config["Recur:TimeZone"]);
var scheduler = new Scheduler(store, clock);
var push = new PushHub(new HttpClient(), config["Push:Connection"], config["Push:Hub"] ?? "recur", null);
await store.EnsureTablesAsync();

switch (command)
{
    case "build":
    {
        var (boards, tasks, dates) = await scheduler.BuildAllAsync(Console.WriteLine);
        Console.WriteLine($"Scheduled {dates} due dates for {tasks} recurring tasks on {boards} boards, up to {Recurrence.Horizon(clock.Today):d MMM yyyy}.");
        return 0;
    }
    case "archive":
    {
        var moved = await scheduler.ArchiveAsync(Console.WriteLine);
        Console.WriteLine($"Archived {moved} due dates from before {clock.Today.Year}.");
        return 0;
    }
    case "remind":
    {
        var sent = await new Reminders(store, push, clock).SendDailyAsync(Console.WriteLine);
        Console.WriteLine($"Sent {sent} morning reminders for {clock.Today:d MMM yyyy}.");
        return 0;
    }
    case "migrate":
    {
        var (tasks, dates, archived) = await store.MigrateKeysAsync();
        Console.WriteLine($"Moved {tasks} tasks to {RecurStore.TaskMasterTable}; re-keyed {dates} due dates and {archived} archived ones.");
        return 0;
    }
    case "seed":
    {
        var phone = Phone.Normalize(config["Phone"]);
        if (phone is null) { Console.Error.WriteLine("Give --phone with a 10-digit Indian mobile number."); return 2; }
        var now = clock.Now;
        var board = await store.CreateBoardAsync(config["Board"] ?? "Office compliance", phone, now);
        var boardName = board.Name;
        const string priya = "9900011111", ravi = "9811122233";
        await store.AddMemberAsync(board.Id, boardName, priya, "Priya Nair", Roles.Editor, phone, now);
        await store.AddMemberAsync(board.Id, boardName, ravi, "Ravi Kumar", Roles.Viewer, phone, now);

        var today = clock.Today;
        var from = today.AddMonths(-14);
        TaskDef T(string title, string cat, string freq, int day = 1, int month = 1, int weekday = 0, int interval = 1, string? who = null, string? notes = null, DateOnly? start = null) =>
            new() { Id = Guid.NewGuid().ToString("N")[..12], Title = title, Category = cat, Frequency = freq, Day = day, Month = month, Weekday = weekday, Interval = interval, Assignee = who, Notes = notes, StartDate = start ?? from };
        TaskDef[] tasks =
        [
            T("GSTR-3B filing", Categories.Compliance, Frequencies.Monthly, day: 20, who: priya, notes: "File on the GST portal; keep the challan in the monthly folder."),
            T("TDS deposit", Categories.Compliance, Frequencies.Monthly, day: 7, who: priya),
            T("Advance tax instalment", Categories.Compliance, Frequencies.Monthly, day: 15, interval: 3, who: phone, start: new DateOnly(today.Year - 1, 6, 1)),
            T("ROC annual return", Categories.Compliance, Frequencies.Annual, month: 11, day: 29, who: phone),
            T("Fire extinguisher AMC", Categories.Renewal, Frequencies.Annual, month: 3, day: 15, who: ravi, notes: "Ask the vendor for refill certificates."),
            T("Lift AMC renewal", Categories.Renewal, Frequencies.Annual, month: 1, day: 10, who: ravi),
            T("Trade licence renewal", Categories.Renewal, Frequencies.Annual, month: 4, day: 30, who: phone),
            T("Domain and email renewal", Categories.Renewal, Frequencies.Annual, month: 8, day: 22),
            T("Office rent", Categories.Payment, Frequencies.Monthly, day: 1, who: priya),
            T("Electricity bill", Categories.Payment, Frequencies.Monthly, day: 12, who: priya),
            T("Internet bill", Categories.Payment, Frequencies.Monthly, day: 0),
            T("Generator test run", Categories.Maintenance, Frequencies.Weekly, weekday: 1, interval: 2, who: ravi),
            T("Server backup restore test", Categories.Maintenance, Frequencies.Monthly, day: 28),
            T("Shop and establishment licence", Categories.Renewal, Frequencies.Once, start: today.AddDays(9), who: phone, notes: "One-time: renewed for 5 years."),
            T("Pay pending water bill", Categories.Payment, Frequencies.Once, start: today.AddDays(-3), who: priya),
        ];
        foreach (var t in tasks)
        {
            await store.SaveTaskAsync(board.Id, t);
            await scheduler.BuildTaskAsync(board.Id, t);
            if (t.Frequency == Frequencies.Once) continue;
            // Recent history: the last 60 days, all done except the latest of every third task (overdue).
            var past = Recurrence.Occurrences(t, today.AddDays(-60), today.AddDays(-1)).ToList();
            await store.UpsertOccurrencesAsync(board.Id, t, past);
            var keepOpen = Array.IndexOf(tasks, t) % 3 == 1 ? 1 : 0;
            foreach (var d in past.Take(past.Count - keepOpen))
                await store.SetDoneAsync(board.Id, d, t.Id, true, t.Assignee ?? phone, now);
        }
        Console.WriteLine($"Created board {board.Name} ({board.Id}) with {tasks.Length} tasks. Owner {phone}, editor {priya}, viewer {ravi}.");
        return 0;
    }
    default:
        Console.Error.WriteLine("Usage: Recur.Jobs build | archive | remind | migrate | seed --phone <mobile> [--board <name>]");
        return 2;
}

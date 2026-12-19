namespace Recur.Core;

/// <summary>
/// The morning reminder: for each person with notifications on, what is due today or overdue (last 30 days)
/// that is theirs: assigned to them, or unassigned on a board where they can edit tasks.
/// </summary>
public sealed class Reminders(RecurStore store, PushHub push, RecurClock clock)
{
    private const int LookbackDays = 30;

    public async Task<int> SendDailyAsync(Action<string> log, CancellationToken ct = default)
    {
        if (!push.Enabled) { log("Push is not configured; nothing sent."); return 0; }
        var today = clock.Today;
        var boardDates = new Dictionary<string, List<Occurrence>>();
        var sent = 0;

        foreach (var phone in await store.ListPushPhonesAsync(ct))
        {
            var mine = new List<Occurrence>();
            foreach (var board in await store.GetBoardsForPhoneAsync(phone, ct))
            {
                if (!boardDates.TryGetValue(board.Id, out var dates))
                    boardDates[board.Id] = dates = await store.GetOccurrencesAsync(board.Id, today.AddDays(-LookbackDays), today, today.Year, ct);
                mine.AddRange(dates.Where(o => o.Status != OccurrenceStatus.Done
                    && (o.Assignee == phone || (o.Assignee is null && Roles.CanEdit(board.Role) && o.Date == today))));
            }
            if (mine.Count == 0) continue;

            await push.SendAsync(PushHub.PhoneTag(phone), Compose(mine, today), ct);
            sent++;
            log($"Reminded {phone[..2]}…{phone[^2..]}: {mine.Count} items");
        }
        return sent;
    }

    public static PushMessage Compose(IReadOnlyCollection<Occurrence> items, DateOnly today)
    {
        var dueToday = items.Count(o => o.Date == today);
        var overdue = items.Count - dueToday;
        var title = (dueToday, overdue) switch
        {
            (> 0, > 0) => $"{dueToday} due today, {overdue} overdue",
            (> 0, _) => dueToday == 1 ? "1 task due today" : $"{dueToday} tasks due today",
            _ => overdue == 1 ? "1 task overdue" : $"{overdue} tasks overdue",
        };
        var names = items.OrderBy(o => o.Date).Select(o => o.Title).Distinct().ToList();
        var body = string.Join(", ", names.Take(3)) + (names.Count > 3 ? $" and {names.Count - 3} more" : "");
        return new PushMessage(title, body, "/", "recur-daily");
    }
}

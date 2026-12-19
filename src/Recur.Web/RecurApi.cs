using System.Security.Claims;
using Recur.Core;

namespace Recur.Web;

/// <summary>
/// JSON API under /api. Every /api/boards/{boardId} route loads the caller's role on that board
/// (404 when they have none) and each endpoint checks what that role may do:
/// owner manages the board and members; owner and editor manage tasks; anyone completes tasks assigned to them.
/// </summary>
public static partial class RecurApi
{
    public sealed record MeDto(string Phone, string Name, string? Photo, IReadOnlyList<Board> Boards, DateOnly Today, DateOnly Horizon, string? PushKey);
    /// <summary>A browser's push subscription; <c>Device</c> is a random id the browser keeps for itself.</summary>
    public sealed record PushDto(string Device, string Endpoint, string P256dh, string Auth);
    public sealed record NameDto(string Name);
    public sealed record DoneDto(bool Done);
    public sealed record AddMemberDto(string Phone, string Name, string Role);
    public sealed record RoleDto(string Role);

    private const string RoleKey = "recur.role";

    /// <summary>The 10-digit phone inda.id puts in Identity.Name.</summary>
    public static string? PhoneOf(ClaimsPrincipal user) =>
        user.Identity?.IsAuthenticated == true ? Phone.Normalize(user.Identity.Name) : null;

    private static string? ClaimName(ClaimsPrincipal user)
    {
        var name = $"{user.FindFirstValue(ClaimTypes.GivenName)} {user.FindFirstValue(ClaimTypes.Surname)}".Trim();
        return name.Length > 0 && Phone.Normalize(name) is null ? name : null;
    }

    private static string RoleOf(HttpContext http) => (string)http.Items[RoleKey]!;

    public static void MapRecurApi(this WebApplication app)
    {
        var api = app.MapGroup("/api").AddEndpointFilter(async (ctx, next) =>
            PhoneOf(ctx.HttpContext.User) is null ? Results.Unauthorized() : await next(ctx));

        // ---------------- me: profile and boards
        api.MapGet("/me", async (ClaimsPrincipal user, RecurStore store, RecurClock clock, PushHub push, CancellationToken ct) =>
        {
            var phone = PhoneOf(user)!;
            var profile = await store.EnsureProfileAsync(phone, ClaimName(user), ct);
            var today = clock.Today;
            return new MeDto(phone, profile.Name, profile.Photo, await store.GetBoardsForPhoneAsync(phone, ct), today, Recurrence.Horizon(today),
                push.Enabled ? push.VapidPublicKey : null);
        });

        // ---------------- me: notifications on this browser
        api.MapPut("/me/push", async (PushDto dto, ClaimsPrincipal user, RecurStore store, PushHub push, RecurClock clock, CancellationToken ct) =>
        {
            if (!push.Enabled) return Results.Problem(statusCode: 503, title: "Notifications aren't set up on this server.");
            if (!DeviceId().IsMatch(dto.Device ?? "")
                || !Uri.TryCreate(dto.Endpoint, UriKind.Absolute, out var endpoint) || endpoint.Scheme != "https"
                || string.IsNullOrEmpty(dto.P256dh) || string.IsNullOrEmpty(dto.Auth))
                return Problem("This browser's push subscription is incomplete. Turn notifications off and on again.");
            var phone = PhoneOf(user)!;
            var id = Installation(phone, dto.Device!);
            await push.SaveInstallationAsync(id, dto.Endpoint, dto.P256dh, dto.Auth, [PushHub.PhoneTag(phone)], ct);
            await store.SavePushDeviceAsync(phone, id, clock.Now, ct);
            return Results.NoContent();
        });

        api.MapDelete("/me/push/{device}", async (string device, ClaimsPrincipal user, RecurStore store, PushHub push, CancellationToken ct) =>
        {
            if (!DeviceId().IsMatch(device)) return Results.NotFound();
            var phone = PhoneOf(user)!;
            var id = Installation(phone, device);
            await push.DeleteInstallationAsync(id, ct);
            await store.RemovePushDeviceAsync(phone, id, ct);
            return Results.NoContent();
        });

        /// Sends a notification to this browser only, so turning them on shows straight away that they work.
        api.MapPost("/me/push/{device}/test", async (string device, ClaimsPrincipal user, PushHub push, CancellationToken ct) =>
        {
            if (!DeviceId().IsMatch(device)) return Results.NotFound();
            await push.SendAsync($"$InstallationId:{{{Installation(PhoneOf(user)!, device)}}}",
                new PushMessage("Notifications are on", "Recur will remind you each morning about what's due, and tell you when a task is assigned to you."), ct);
            return Results.NoContent();
        });

        api.MapPut("/me", async (NameDto dto, ClaimsPrincipal user, RecurStore store, CancellationToken ct) =>
        {
            var name = dto.Name?.Trim() ?? "";
            if (name.Length is 0 or > 60) return Problem("Enter your name (up to 60 characters).");
            await store.SetProfileNameAsync(PhoneOf(user)!, name, ct);
            return Results.NoContent();
        });

        // Body: a JPEG (the page resizes the picked image before upload).
        api.MapPut("/me/photo", async (HttpRequest request, ClaimsPrincipal user, RecurStore store, PhotoStore photos, RecurClock clock, CancellationToken ct) =>
        {
            if (request.ContentLength is > PhotoStore.MaxBytes) return Problem("Pick a smaller picture.");
            using var buffer = new MemoryStream();
            await request.Body.CopyToAsync(buffer, ct);
            var phone = PhoneOf(user)!;
            if (!await photos.SaveAsync(phone, buffer.ToArray(), ct)) return Problem("Pick a JPEG, PNG or WebP picture under 300 KB.");
            await store.SetPhotoVersionAsync(phone, clock.Now.UtcTicks, ct);
            return Results.Ok(await store.GetProfileAsync(phone, ct));
        }).Accepts<byte[]>("image/jpeg");

        api.MapDelete("/me/photo", async (ClaimsPrincipal user, RecurStore store, PhotoStore photos, CancellationToken ct) =>
        {
            var phone = PhoneOf(user)!;
            await photos.DeleteAsync(phone, ct);
            await store.SetPhotoVersionAsync(phone, null, ct);
            return Results.NoContent();
        });

        api.MapPost("/boards", async (NameDto dto, ClaimsPrincipal user, RecurStore store, RecurClock clock, CancellationToken ct) =>
        {
            var name = dto.Name?.Trim() ?? "";
            if (name.Length is 0 or > 80) return Problem("Give the board a name (up to 80 characters).");
            var board = await store.CreateBoardAsync(name, PhoneOf(user)!, clock.Now, ct);
            return Results.Created($"/api/boards/{board.Id}", board);
        });

        // ---------------- one board
        var board = api.MapGroup("/boards/{boardId}").AddEndpointFilter(async (ctx, next) =>
        {
            var http = ctx.HttpContext;
            var store = http.RequestServices.GetRequiredService<RecurStore>();
            var role = await store.GetRoleAsync(PhoneOf(http.User)!, http.GetRouteValue("boardId") as string ?? "", http.RequestAborted);
            if (role is null) return Results.NotFound(); // not 403, so board ids can't be probed
            http.Items[RoleKey] = role;
            return await next(ctx);
        });

        board.MapPut("", async (string boardId, NameDto dto, HttpContext http, RecurStore store, CancellationToken ct) =>
        {
            if (RoleOf(http) != Roles.Owner) return Forbidden("Only the board's owners can rename it.");
            var name = dto.Name?.Trim() ?? "";
            if (name.Length is 0 or > 80) return Problem("Give the board a name (up to 80 characters).");
            await store.RenameBoardAsync(boardId, name, ct);
            return Results.NoContent();
        });

        board.MapDelete("", async (string boardId, HttpContext http, RecurStore store, CancellationToken ct) =>
        {
            if (RoleOf(http) != Roles.Owner) return Forbidden("Only the board's owners can delete it.");
            await store.DeleteBoardAsync(boardId, ct);
            return Results.NoContent();
        });

        // ---------------- members
        board.MapGet("/members", (string boardId, RecurStore store, CancellationToken ct) => store.GetMembersAsync(boardId, ct));

        board.MapPost("/members", async (string boardId, AddMemberDto dto, HttpContext http, RecurStore store, RecurClock clock, CancellationToken ct) =>
        {
            if (RoleOf(http) != Roles.Owner) return Forbidden("Only the board's owners can invite people.");
            var phone = Phone.Normalize(dto.Phone);
            if (phone is null) return Problem("Enter a 10-digit Indian mobile number.");
            var name = dto.Name?.Trim() ?? "";
            if (name.Length is 0 or > 60) return Problem("Enter the person's name.");
            if (!Roles.All.Contains(dto.Role)) return Problem("Pick what they can do on the board.");
            if (await store.GetRoleAsync(phone, boardId, ct) is not null) return Problem("That number is already on this board.");
            await store.AddMemberAsync(boardId, await store.GetBoardNameAsync(boardId, ct) ?? "", phone, name, dto.Role, PhoneOf(http.User)!, clock.Now, ct);
            return Results.Ok();
        });

        board.MapPut("/members/{phone}", async (string boardId, string phone, RoleDto dto, HttpContext http, RecurStore store, CancellationToken ct) =>
        {
            if (RoleOf(http) != Roles.Owner) return Forbidden("Only the board's owners can change what people can do.");
            if (!Roles.All.Contains(dto.Role)) return Problem("Pick what they can do on the board.");
            var members = await store.GetMembersAsync(boardId, ct);
            var member = members.FirstOrDefault(m => m.Phone == phone);
            if (member is null) return Results.NotFound();
            if (member.Role == Roles.Owner && dto.Role != Roles.Owner && members.Count(m => m.Role == Roles.Owner) == 1)
                return Problem("A board needs at least one owner. Make someone else an owner first.");
            await store.SetRoleAsync(boardId, phone, dto.Role, ct);
            return Results.NoContent();
        });

        // Owners remove anyone; anyone can remove themselves (leave).
        board.MapDelete("/members/{phone}", async (string boardId, string phone, HttpContext http, RecurStore store, CancellationToken ct) =>
        {
            var self = phone == PhoneOf(http.User);
            if (!self && RoleOf(http) != Roles.Owner) return Forbidden("Only the board's owners can remove people.");
            var members = await store.GetMembersAsync(boardId, ct);
            var member = members.FirstOrDefault(m => m.Phone == phone);
            if (member is null) return Results.NotFound();
            if (member.Role == Roles.Owner && members.Count(m => m.Role == Roles.Owner) == 1)
                return Problem(members.Count == 1
                    ? "You're the only member. Delete the board instead."
                    : "A board needs at least one owner. Make someone else an owner first.");
            await store.RemoveMemberAsync(boardId, phone, ct);
            return Results.NoContent();
        });

        // ---------------- tasks
        board.MapGet("/tasks", (string boardId, RecurStore store, CancellationToken ct) => store.GetTasksAsync(boardId, ct));

        board.MapPost("/tasks", async (string boardId, TaskDef dto, HttpContext http, RecurStore store, Scheduler scheduler, CancellationToken ct) =>
        {
            if (!Roles.CanEdit(RoleOf(http))) return Forbidden("You can view this board but not change its tasks.");
            var task = Clean(dto) with { Id = Guid.NewGuid().ToString("N")[..12] };
            if (await Check(boardId, task, store, ct) is { } bad) return bad;
            await store.SaveTaskAsync(boardId, task, ct);
            await scheduler.BuildTaskAsync(boardId, task, ct);
            await NotifyAssigneeAsync(http, boardId, task, null, store, ct);
            return Results.Created($"/api/boards/{boardId}/tasks/{task.Id}", task);
        });

        board.MapPut("/tasks/{id}", async (string boardId, string id, TaskDef dto, HttpContext http, RecurStore store, Scheduler scheduler, CancellationToken ct) =>
        {
            if (!Roles.CanEdit(RoleOf(http))) return Forbidden("You can view this board but not change its tasks.");
            if (await store.GetTaskAsync(boardId, id, ct) is not { } before) return Results.NotFound();
            var task = Clean(dto) with { Id = id };
            if (await Check(boardId, task, store, ct) is { } bad) return bad;
            await store.SaveTaskAsync(boardId, task, ct);
            await scheduler.BuildTaskAsync(boardId, task, ct);
            await NotifyAssigneeAsync(http, boardId, task, before.Assignee, store, ct);
            return Results.Ok(task);
        });

        board.MapDelete("/tasks/{id}", async (string boardId, string id, HttpContext http, RecurStore store, Scheduler scheduler, CancellationToken ct) =>
        {
            if (!Roles.CanEdit(RoleOf(http))) return Forbidden("You can view this board but not change its tasks.");
            if (await store.GetTaskAsync(boardId, id, ct) is null) return Results.NotFound();
            await store.DeleteTaskAsync(boardId, id, ct);
            await scheduler.RemoveTaskAsync(boardId, id, ct);
            return Results.NoContent();
        });

        // ---------------- due dates
        board.MapGet("/occurrences", async (string boardId, DateOnly from, DateOnly to, RecurStore store, RecurClock clock, CancellationToken ct) =>
        {
            if (to < from || to.DayNumber - from.DayNumber > 800) return Problem("Ask for at most 800 days at a time.");
            return Results.Ok(await store.GetOccurrencesAsync(boardId, from, to, clock.Today.Year, ct));
        });

        board.MapPut("/occurrences/{date}/{taskId}", async (string boardId, DateOnly date, string taskId, DoneDto dto,
            HttpContext http, RecurStore store, RecurClock clock, CancellationToken ct) =>
        {
            var phone = PhoneOf(http.User)!;
            var occ = await store.GetOccurrenceAsync(boardId, date, taskId, ct);
            if (occ is null) return Results.NotFound();
            if (!Roles.CanEdit(RoleOf(http)) && occ.Assignee != phone) return Forbidden("You can only tick off tasks assigned to you.");
            await store.SetDoneAsync(boardId, date, taskId, dto.Done, phone, clock.Now, ct);
            return Results.NoContent();
        });
    }

    /// <summary>Serves profilepic/{phone}.jpg to the person themself and anyone who shares a board with them.</summary>
    public static void MapProfilePhotos(this WebApplication app) =>
        app.MapGet($"/{PhotoStore.Container}/{{file}}", async (string file, HttpContext http, RecurStore store, PhotoStore photos, CancellationToken ct) =>
        {
            var me = PhoneOf(http.User);
            var phone = file.EndsWith(".jpg") ? Phone.Normalize(file[..^4]) : null;
            if (me is null) return Results.Unauthorized();
            if (phone is null) return Results.NotFound();
            if (phone != me)
            {
                var mine = (await store.GetBoardsForPhoneAsync(me, ct)).Select(b => b.Id).ToHashSet();
                var theirs = await store.GetBoardsForPhoneAsync(phone, ct);
                if (!theirs.Any(b => mine.Contains(b.Id))) return Results.NotFound();
            }
            var stream = await photos.OpenAsync(phone, ct);
            if (stream is null) return Results.NotFound();
            http.Response.Headers.CacheControl = "private, max-age=31536000, immutable"; // URLs carry ?v=
            return Results.Stream(stream, "image/jpeg");
        });

    /// <summary>Validates the task and that its assignee is on the board.</summary>
    private static string Installation(string phone, string device) => $"{phone}-{device}";

    [System.Text.RegularExpressions.GeneratedRegex("^[a-z0-9-]{8,64}$")]
    private static partial System.Text.RegularExpressions.Regex DeviceId();

    /// <summary>Tells someone a task was just assigned to them (not when they assigned it themselves). Never fails the request.</summary>
    private static async Task NotifyAssigneeAsync(HttpContext http, string boardId, TaskDef task, string? before, RecurStore store, CancellationToken ct)
    {
        var push = http.RequestServices.GetRequiredService<PushHub>();
        var me = PhoneOf(http.User)!;
        if (!push.Enabled || task.Assignee is not { } to || to == before || to == me) return;
        try
        {
            var who = (await store.GetProfileAsync(me, ct))?.Name is { Length: > 0 } n ? n : "Someone";
            var board = await store.GetBoardNameAsync(boardId, ct) ?? "a board";
            await push.SendAsync(PushHub.PhoneTag(to), new PushMessage($"{who} assigned you a task", $"{task.Title}, on {board}.", "/", $"assign-{task.Id}"), ct);
        }
        catch (Exception e)
        {
            http.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger("Recur.Push").LogWarning(e, "Assignment notice failed");
        }
    }

    private static async Task<IResult?> Check(string boardId, TaskDef task, RecurStore store, CancellationToken ct)
    {
        if (Recurrence.Validate(task) is { Count: > 0 } errors) return Problem(errors);
        if (task.Assignee is { } a && await store.GetRoleAsync(a, boardId, ct) is null) return Problem("Assign the task to someone on this board.");
        return null;
    }

    private static TaskDef Clean(TaskDef t) => t with
    {
        Title = t.Title?.Trim() ?? "",
        Interval = t.Frequency == Frequencies.Once ? 1 : t.Interval,
        EndDate = t.Frequency == Frequencies.Once ? null : t.EndDate,
        Assignee = Phone.Normalize(t.Assignee),
        Notes = string.IsNullOrWhiteSpace(t.Notes) ? null : t.Notes.Trim(),
    };

    private static IResult Problem(params IEnumerable<string> errors) =>
        Results.Problem(statusCode: 400, title: string.Join(" ", errors));

    private static IResult Forbidden(string message) => Results.Problem(statusCode: 403, title: message);
}

using Azure;
using Azure.Data.Tables;

namespace Recur.Core;

/// <summary>
/// Azure Table Storage access. See DATA_MODEL.md.
/// <list type="bullet">
/// <item>RecurSettings: PartitionKey = board id; RowKey = "board" or "mem|{phone}".</item>
/// <item>RecurTaskMaster: PartitionKey = board id; RowKey = task id (the task and its repeat rule).</item>
/// <item>RecurTasks: PartitionKey = board id; RowKey = "{yyyy-MM-dd}|{taskId}" (due dates).</item>
/// <item>RecurTasksArchive: PartitionKey = "{board id}|{year}"; RowKey as in RecurTasks.</item>
/// <item>RecurUsers: PartitionKey = phone; RowKey = "profile", "board|{board id}" (the boards this phone can open, with its role)
/// or "push|{installation id}" (a browser with notifications on).</item>
/// </list>
/// </summary>
public sealed class RecurStore(TableServiceClient service)
{
    public const string SettingsTable = "RecurSettings";
    public const string TaskMasterTable = "RecurTaskMaster";
    public const string TasksTable = "RecurTasks";
    public const string ArchiveTable = "RecurTasksArchive";
    public const string UsersTable = "RecurUsers";

    private readonly TableClient _settings = service.GetTableClient(SettingsTable);
    private readonly TableClient _master = service.GetTableClient(TaskMasterTable);
    private readonly TableClient _tasks = service.GetTableClient(TasksTable);
    private readonly TableClient _archive = service.GetTableClient(ArchiveTable);
    private readonly TableClient _users = service.GetTableClient(UsersTable);

    private const string BoardRow = "board";
    private const string MemPrefix = "mem|";
    private const string ProfileRow = "profile";
    private const string UserBoardPrefix = "board|";
    private const string PushPrefix = "push|";

    private static string OccKey(DateOnly date, string taskId) => $"{date:yyyy-MM-dd}|{taskId}";
    private static string OccFrom(DateOnly date) => $"{date:yyyy-MM-dd}";
    /// <summary>Exclusive upper bound for every key that starts with <paramref name="prefix"/>.</summary>
    private static string PrefixEnd(string prefix) => prefix[..^1] + (char)(prefix[^1] + 1);

    public async Task EnsureTablesAsync(CancellationToken ct = default)
    {
        await _settings.CreateIfNotExistsAsync(ct);
        await _master.CreateIfNotExistsAsync(ct);
        await _tasks.CreateIfNotExistsAsync(ct);
        await _archive.CreateIfNotExistsAsync(ct);
        await _users.CreateIfNotExistsAsync(ct);
    }

    // ------------------------------------------------------------------ profiles

    public async Task<Profile?> GetProfileAsync(string phone, CancellationToken ct = default)
    {
        var e = await _users.GetEntityIfExistsAsync<TableEntity>(phone, ProfileRow, cancellationToken: ct);
        return e.HasValue ? ToProfile(e.Value!) : null;
    }

    /// <summary>Creates the profile on first sign-in, named from the identity provider when it gave a name.</summary>
    public async Task<Profile> EnsureProfileAsync(string phone, string? name, CancellationToken ct = default)
    {
        if (await GetProfileAsync(phone, ct) is { } p) return p;
        var e = new TableEntity(phone, ProfileRow) { ["Name"] = name ?? "" };
        try { await _users.AddEntityAsync(e, ct); } catch (RequestFailedException ex) when (ex.Status == 409) { }
        return (await GetProfileAsync(phone, ct))!;
    }

    public Task SetProfileNameAsync(string phone, string name, CancellationToken ct = default) =>
        _users.UpsertEntityAsync(new TableEntity(phone, ProfileRow) { ["Name"] = name }, TableUpdateMode.Merge, ct);

    /// <summary>Records that the photo blob changed (version = ticks, for cache-busting) or was removed (null).</summary>
    public async Task SetPhotoVersionAsync(string phone, long? version, CancellationToken ct = default)
    {
        var found = await _users.GetEntityIfExistsAsync<TableEntity>(phone, ProfileRow, cancellationToken: ct);
        var e = found.HasValue ? found.Value! : new TableEntity(phone, ProfileRow) { ["Name"] = "" };
        e.Remove("PhotoVersion");
        if (version is { } v) e["PhotoVersion"] = v;
        await _users.UpsertEntityAsync(e, TableUpdateMode.Replace, ct);
    }

    // ------------------------------------------------------------------ push devices

    public Task SavePushDeviceAsync(string phone, string installationId, DateTimeOffset now, CancellationToken ct = default) =>
        _users.UpsertEntityAsync(new TableEntity(phone, PushPrefix + installationId) { ["AddedAt"] = now }, TableUpdateMode.Replace, ct);

    public Task RemovePushDeviceAsync(string phone, string installationId, CancellationToken ct = default) =>
        _users.DeleteEntityAsync(phone, PushPrefix + installationId, ETag.All, ct);

    /// <summary>Phones with at least one browser that has notifications on.</summary>
    public async Task<List<string>> ListPushPhonesAsync(CancellationToken ct = default)
    {
        var phones = new HashSet<string>();
        await foreach (var e in _users.QueryAsync<TableEntity>(
            TableClient.CreateQueryFilter($"RowKey ge {PushPrefix} and RowKey lt {PrefixEnd(PushPrefix)}"), select: ["PartitionKey"], cancellationToken: ct))
            phones.Add(e.PartitionKey);
        return phones.Order().ToList();
    }

    private static Profile ToProfile(TableEntity e) => new(e.PartitionKey, e.GetString("Name") ?? "", PhotoUrl(e));

    /// <summary>The app-served path of the photo blob, versioned so a new photo isn't served from cache.</summary>
    private static string? PhotoUrl(TableEntity e) =>
        e.GetInt64("PhotoVersion") is { } v ? $"/{PhotoStore.Container}/{PhotoStore.BlobName(e.PartitionKey)}?v={v}" : null;

    // ------------------------------------------------------------------ boards

    public async Task<List<Board>> GetBoardsForPhoneAsync(string phone, CancellationToken ct = default)
    {
        var list = new List<Board>();
        await foreach (var e in QueryPrefix(_users, phone, UserBoardPrefix, ct))
            list.Add(new Board(e.RowKey[UserBoardPrefix.Length..], e.GetString("BoardName") ?? "", e.GetString("Role") ?? Roles.Viewer));
        return list.OrderBy(b => b.Name, StringComparer.OrdinalIgnoreCase).ToList();
    }

    /// <summary>The phone's role on the board, or null when it is not a member.</summary>
    public async Task<string?> GetRoleAsync(string phone, string boardId, CancellationToken ct = default)
    {
        var e = await _users.GetEntityIfExistsAsync<TableEntity>(phone, UserBoardPrefix + boardId, select: ["Role"], cancellationToken: ct);
        return e.HasValue ? e.Value!.GetString("Role") : null;
    }

    public async Task<Board> CreateBoardAsync(string name, string phone, DateTimeOffset now, CancellationToken ct = default)
    {
        var id = Guid.NewGuid().ToString("N")[..12];
        await _settings.AddEntityAsync(new TableEntity(id, BoardRow) { ["Name"] = name, ["CreatedBy"] = phone, ["CreatedAt"] = now }, ct);
        await AddMemberAsync(id, name, phone, "", Roles.Owner, phone, now, ct);
        return new Board(id, name, Roles.Owner);
    }

    public async Task<string?> GetBoardNameAsync(string boardId, CancellationToken ct = default)
    {
        var e = await _settings.GetEntityIfExistsAsync<TableEntity>(boardId, BoardRow, cancellationToken: ct);
        return e.HasValue ? e.Value!.GetString("Name") : null;
    }

    /// <summary>Renames the board and the copy of its name every member's board list holds.</summary>
    public async Task RenameBoardAsync(string boardId, string name, CancellationToken ct = default)
    {
        await _settings.UpsertEntityAsync(new TableEntity(boardId, BoardRow) { ["Name"] = name }, TableUpdateMode.Merge, ct);
        await foreach (var m in QueryPrefix(_settings, boardId, MemPrefix, ct))
            await _users.UpsertEntityAsync(new TableEntity(m.RowKey[MemPrefix.Length..], UserBoardPrefix + boardId) { ["BoardName"] = name }, TableUpdateMode.Merge, ct);
    }

    /// <summary>Deletes the board, its tasks and due dates (archived ones too), and every member's link to it.</summary>
    public async Task DeleteBoardAsync(string boardId, CancellationToken ct = default)
    {
        var settings = await KeysAsync(_settings, boardId, ct);
        var defs = await KeysAsync(_master, boardId, ct);
        var live = await KeysAsync(_tasks, boardId, ct);
        foreach (var m in settings.Where(e => e.RowKey.StartsWith(MemPrefix)))
            await _users.DeleteEntityAsync(m.RowKey[MemPrefix.Length..], UserBoardPrefix + boardId, ETag.All, ct);

        var archived = new List<TableEntity>();
        var lo = boardId + "|";
        await foreach (var e in _archive.QueryAsync<TableEntity>(
            TableClient.CreateQueryFilter($"PartitionKey ge {lo} and PartitionKey lt {PrefixEnd(lo)}"), select: ["PartitionKey", "RowKey"], cancellationToken: ct))
            archived.Add(e);
        await SubmitAsync(_archive, archived.Select(e => new TableTransactionAction(TableTransactionActionType.Delete, e, ETag.All)), ct);
        await SubmitAsync(_tasks, live.Select(e => new TableTransactionAction(TableTransactionActionType.Delete, e, ETag.All)), ct);
        await SubmitAsync(_master, defs.Select(e => new TableTransactionAction(TableTransactionActionType.Delete, e, ETag.All)), ct);
        await SubmitAsync(_settings, settings.Select(e => new TableTransactionAction(TableTransactionActionType.Delete, e, ETag.All)), ct);
    }

    private static async Task<List<TableEntity>> KeysAsync(TableClient table, string boardId, CancellationToken ct)
    {
        var rows = new List<TableEntity>();
        await foreach (var e in table.QueryAsync<TableEntity>(TableClient.CreateQueryFilter($"PartitionKey eq {boardId}"), select: ["PartitionKey", "RowKey"], cancellationToken: ct))
            rows.Add(e);
        return rows;
    }

    public async Task<List<string>> ListBoardIdsAsync(CancellationToken ct = default)
    {
        var ids = new List<string>();
        await foreach (var e in _settings.QueryAsync<TableEntity>($"RowKey eq '{BoardRow}'", select: ["PartitionKey"], cancellationToken: ct))
            ids.Add(e.PartitionKey);
        return ids;
    }

    // ------------------------------------------------------------------ members

    /// <summary>Members with their own profile name and photo where they have one.</summary>
    public async Task<List<Member>> GetMembersAsync(string boardId, CancellationToken ct = default)
    {
        var rows = new List<TableEntity>();
        await foreach (var e in QueryPrefix(_settings, boardId, MemPrefix, ct)) rows.Add(e);
        var members = await Task.WhenAll(rows.Select(async e =>
        {
            var phone = e.RowKey[MemPrefix.Length..];
            var profile = await GetProfileAsync(phone, ct);
            var name = profile is { Name.Length: > 0 } ? profile.Name : e.GetString("Name") ?? "";
            return new Member(phone, name, e.GetString("Role") ?? Roles.Viewer, profile?.Photo, e.GetString("AddedBy"), e.GetDateTimeOffset("AddedAt"));
        }));
        return members.OrderBy(m => m.Role switch { Roles.Owner => 0, Roles.Editor => 1, _ => 2 })
            .ThenBy(m => m.Name, StringComparer.OrdinalIgnoreCase).ToList();
    }

    /// <summary>Writes the member row in the board's partition and the board link in the person's RecurUsers partition.</summary>
    public async Task AddMemberAsync(string boardId, string boardName, string phone, string name, string role, string addedBy, DateTimeOffset now, CancellationToken ct = default)
    {
        await _settings.UpsertEntityAsync(new TableEntity(boardId, MemPrefix + phone)
        { ["Name"] = name, ["Role"] = role, ["AddedBy"] = addedBy, ["AddedAt"] = now }, TableUpdateMode.Replace, ct);
        await _users.UpsertEntityAsync(new TableEntity(phone, UserBoardPrefix + boardId) { ["BoardName"] = boardName, ["Role"] = role }, TableUpdateMode.Replace, ct);
    }

    public async Task SetRoleAsync(string boardId, string phone, string role, CancellationToken ct = default)
    {
        await _settings.UpdateEntityAsync(new TableEntity(boardId, MemPrefix + phone) { ["Role"] = role }, ETag.All, TableUpdateMode.Merge, ct);
        await _users.UpdateEntityAsync(new TableEntity(phone, UserBoardPrefix + boardId) { ["Role"] = role }, ETag.All, TableUpdateMode.Merge, ct);
    }

    public async Task RemoveMemberAsync(string boardId, string phone, CancellationToken ct = default)
    {
        await _users.DeleteEntityAsync(phone, UserBoardPrefix + boardId, ETag.All, ct);
        await _settings.DeleteEntityAsync(boardId, MemPrefix + phone, ETag.All, ct);
    }

    // ------------------------------------------------------------------ tasks

    public async Task<List<TaskDef>> GetTasksAsync(string boardId, CancellationToken ct = default)
    {
        var list = new List<TaskDef>();
        await foreach (var e in _master.QueryAsync<TableEntity>(TableClient.CreateQueryFilter($"PartitionKey eq {boardId}"), cancellationToken: ct)) list.Add(ToDef(e));
        return list.OrderBy(t => t.Title, StringComparer.OrdinalIgnoreCase).ToList();
    }

    public async Task<TaskDef?> GetTaskAsync(string boardId, string id, CancellationToken ct = default)
    {
        var e = await _master.GetEntityIfExistsAsync<TableEntity>(boardId, id, cancellationToken: ct);
        return e.HasValue ? ToDef(e.Value!) : null;
    }

    public Task SaveTaskAsync(string boardId, TaskDef t, CancellationToken ct = default) =>
        _master.UpsertEntityAsync(new TableEntity(boardId, t.Id)
        {
            ["Title"] = t.Title,
            ["Category"] = t.Category,
            ["Frequency"] = t.Frequency,
            ["Interval"] = t.Interval,
            ["Weekday"] = t.Weekday,
            ["Day"] = t.Day,
            ["Month"] = t.Month,
            ["StartDate"] = t.StartDate.ToString("yyyy-MM-dd"),
            ["EndDate"] = t.EndDate?.ToString("yyyy-MM-dd"),
            ["Assignee"] = t.Assignee,
            ["Notes"] = t.Notes,
        }, TableUpdateMode.Replace, ct);

    public Task DeleteTaskAsync(string boardId, string id, CancellationToken ct = default) =>
        _master.DeleteEntityAsync(boardId, id, ETag.All, ct);

    private static TaskDef ToDef(TableEntity e) => new()
    {
        Id = e.RowKey,
        Title = e.GetString("Title") ?? "",
        Category = e.GetString("Category") ?? Categories.Compliance,
        Frequency = e.GetString("Frequency") ?? Frequencies.Monthly,
        Interval = e.GetInt32("Interval") ?? 1,
        Weekday = e.GetInt32("Weekday") ?? 0,
        Day = e.GetInt32("Day") ?? 1,
        Month = e.GetInt32("Month") ?? 1,
        StartDate = DateOnly.Parse(e.GetString("StartDate")!),
        EndDate = e.GetString("EndDate") is { Length: > 0 } end ? DateOnly.Parse(end) : null,
        Assignee = e.GetString("Assignee") is { Length: > 0 } a ? a : null,
        Notes = e.GetString("Notes"),
    };

    // ------------------------------------------------------------------ occurrences

    /// <summary>Due dates in [from, to]. Years before <paramref name="currentYear"/> are read from the archive too.</summary>
    public async Task<List<Occurrence>> GetOccurrencesAsync(string boardId, DateOnly from, DateOnly to, int currentYear, CancellationToken ct = default)
    {
        var lo = OccFrom(from);
        var hi = OccFrom(to.AddDays(1));
        var byKey = new Dictionary<string, Occurrence>();
        for (int y = from.Year; y <= Math.Min(to.Year, currentYear - 1); y++)
            await foreach (var e in _archive.QueryAsync<TableEntity>(
                TableClient.CreateQueryFilter($"PartitionKey eq {$"{boardId}|{y}"} and RowKey ge {lo} and RowKey lt {hi}"), cancellationToken: ct))
                byKey[e.RowKey] = ToOcc(e);
        await foreach (var e in _tasks.QueryAsync<TableEntity>(
            TableClient.CreateQueryFilter($"PartitionKey eq {boardId} and RowKey ge {lo} and RowKey lt {hi}"), cancellationToken: ct))
            byKey[e.RowKey] = ToOcc(e);
        return byKey.Values.OrderBy(o => o.Date).ThenBy(o => o.Title, StringComparer.OrdinalIgnoreCase).ToList();
    }

    public async Task<Occurrence?> GetOccurrenceAsync(string boardId, DateOnly date, string taskId, CancellationToken ct = default)
    {
        var e = await _tasks.GetEntityIfExistsAsync<TableEntity>(boardId, OccKey(date, taskId), cancellationToken: ct);
        return e.HasValue ? ToOcc(e.Value!) : null;
    }

    /// <summary>Marks a due date done or open. Returns false when it does not exist (or is archived).</summary>
    public async Task<bool> SetDoneAsync(string boardId, DateOnly date, string taskId, bool done, string by, DateTimeOffset now, CancellationToken ct = default)
    {
        var found = await _tasks.GetEntityIfExistsAsync<TableEntity>(boardId, OccKey(date, taskId), cancellationToken: ct);
        if (!found.HasValue) return false;
        var e = found.Value!;
        e["Status"] = done ? OccurrenceStatus.Done : OccurrenceStatus.Open;
        e.Remove("DoneAt");
        e.Remove("DoneBy");
        if (done) { e["DoneAt"] = now; e["DoneBy"] = by; }
        await _tasks.UpdateEntityAsync(e, e.ETag, TableUpdateMode.Replace, ct);
        return true;
    }

    /// <summary>A task's due dates in the live table, from <paramref name="from"/> on (or all when null).</summary>
    public async Task<List<Occurrence>> GetTaskOccurrencesAsync(string boardId, string taskId, DateOnly? from, CancellationToken ct = default)
    {
        var lo = from is { } f ? OccFrom(f) : "";
        var list = new List<Occurrence>();
        await foreach (var e in _tasks.QueryAsync<TableEntity>(
            TableClient.CreateQueryFilter($"PartitionKey eq {boardId} and RowKey ge {lo} and TaskId eq {taskId}"), cancellationToken: ct))
            list.Add(ToOcc(e));
        return list;
    }

    /// <summary>
    /// Creates missing due dates and refreshes the copied title, category and assignee of existing ones.
    /// Merge mode never touches Status, so dates already marked done stay done.
    /// </summary>
    public Task UpsertOccurrencesAsync(string boardId, TaskDef t, IEnumerable<DateOnly> dates, CancellationToken ct = default) =>
        SubmitAsync(_tasks, dates.Select(d => new TableTransactionAction(TableTransactionActionType.UpsertMerge,
            new TableEntity(boardId, OccKey(d, t.Id))
            {
                ["TaskId"] = t.Id,
                ["DueDate"] = d.ToString("yyyy-MM-dd"),
                ["Title"] = t.Title,
                ["Category"] = t.Category,
                ["Assignee"] = t.Assignee ?? "",
            })), ct);

    public Task DeleteOccurrencesAsync(string boardId, string taskId, IEnumerable<DateOnly> dates, CancellationToken ct = default) =>
        SubmitAsync(_tasks, dates.Select(d => new TableTransactionAction(TableTransactionActionType.Delete,
            new TableEntity(boardId, OccKey(d, taskId)), ETag.All)), ct);

    /// <summary>Moves due dates before 1 January of <paramref name="beforeYear"/> into the archive table.</summary>
    public async Task<int> ArchiveOccurrencesAsync(string boardId, int beforeYear, CancellationToken ct = default)
    {
        var rows = new List<TableEntity>();
        await foreach (var e in _tasks.QueryAsync<TableEntity>(
            TableClient.CreateQueryFilter($"PartitionKey eq {boardId} and RowKey lt {OccFrom(new DateOnly(beforeYear, 1, 1))}"), cancellationToken: ct))
            rows.Add(e);

        foreach (var year in rows.GroupBy(r => r.RowKey[..4]))
            await SubmitAsync(_archive, year.Select(r =>
                new TableTransactionAction(TableTransactionActionType.UpsertReplace, new TableEntity(r) { PartitionKey = $"{boardId}|{year.Key}" })), ct);
        await SubmitAsync(_tasks, rows.Select(r => new TableTransactionAction(TableTransactionActionType.Delete, r, ETag.All)), ct);
        return rows.Count;
    }

    private static Occurrence ToOcc(TableEntity e) => new()
    {
        Date = DateOnly.Parse(e.GetString("DueDate") ?? e.RowKey[..10]),
        TaskId = e.GetString("TaskId") ?? "",
        Title = e.GetString("Title") ?? "",
        Category = e.GetString("Category") ?? "",
        Assignee = e.GetString("Assignee") is { Length: > 0 } a ? a : null,
        Status = e.GetString("Status") ?? OccurrenceStatus.Open,
        DoneAt = e.GetDateTimeOffset("DoneAt"),
        DoneBy = e.GetString("DoneBy"),
    };

    // ------------------------------------------------------------------ migration

    /// <summary>
    /// One-off move to the current layout: task rules ("def|{id}" in RecurSettings) go to RecurTaskMaster keyed by
    /// task id, and due dates in RecurTasks and the archive lose their "occ|" prefix. Safe to run again.
    /// </summary>
    public async Task<(int Tasks, int Dates, int Archived)> MigrateKeysAsync(CancellationToken ct = default)
    {
        await EnsureTablesAsync(ct);
        return (await MoveAsync(_settings, _master, "def|", ct), await MoveAsync(_tasks, _tasks, "occ|", ct), await MoveAsync(_archive, _archive, "occ|", ct));

        static async Task<int> MoveAsync(TableClient from, TableClient to, string prefix, CancellationToken ct)
        {
            var rows = new List<TableEntity>();
            await foreach (var e in from.QueryAsync<TableEntity>($"RowKey ge '{prefix}' and RowKey lt '{PrefixEnd(prefix)}'", cancellationToken: ct)) rows.Add(e);
            await SubmitAsync(to, rows.Select(r => new TableTransactionAction(TableTransactionActionType.UpsertReplace,
                new TableEntity(r) { RowKey = r.RowKey[prefix.Length..] })), ct);
            await SubmitAsync(from, rows.Select(r => new TableTransactionAction(TableTransactionActionType.Delete, r, ETag.All)), ct);
            return rows.Count;
        }
    }

    // ------------------------------------------------------------------ helpers

    private static AsyncPageable<TableEntity> QueryPrefix(TableClient table, string pk, string prefix, CancellationToken ct) =>
        table.QueryAsync<TableEntity>(
            TableClient.CreateQueryFilter($"PartitionKey eq {pk} and RowKey ge {prefix} and RowKey lt {PrefixEnd(prefix)}"), cancellationToken: ct);

    /// <summary>Entity group transactions: same partition, at most 100 actions each.</summary>
    private static async Task SubmitAsync(TableClient table, IEnumerable<TableTransactionAction> actions, CancellationToken ct)
    {
        foreach (var partition in actions.GroupBy(a => a.Entity.PartitionKey))
            foreach (var chunk in partition.Chunk(100))
                await table.SubmitTransactionAsync(chunk, ct);
    }
}

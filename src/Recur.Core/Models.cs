namespace Recur.Core;

/// <summary>A task on a board: recurring (weekly / monthly / annual) or one-time.</summary>
public sealed record TaskDef
{
    public string Id { get; init; } = "";
    public string Title { get; init; } = "";
    public string Category { get; init; } = Categories.Compliance;
    public string Frequency { get; init; } = Frequencies.Monthly;
    /// <summary>Every N weeks, months or years. 1 = every. Ignored for one-time tasks.</summary>
    public int Interval { get; init; } = 1;
    /// <summary>Weekly only. 0 = Sunday.</summary>
    public int Weekday { get; init; }
    /// <summary>Monthly: 1–31, 0 = last day. Annual: day of month.</summary>
    public int Day { get; init; } = 1;
    /// <summary>Annual only. 1–12.</summary>
    public int Month { get; init; } = 1;
    /// <summary>First possible due date; for a one-time task, the due date.</summary>
    public DateOnly StartDate { get; init; }
    public DateOnly? EndDate { get; init; }
    /// <summary>Phone of the board member it is assigned to, or null.</summary>
    public string? Assignee { get; init; }
    public string? Notes { get; init; }
}

/// <summary>One due date of a task.</summary>
public sealed record Occurrence
{
    public DateOnly Date { get; init; }
    public string TaskId { get; init; } = "";
    public string Title { get; init; } = "";
    public string Category { get; init; } = "";
    public string? Assignee { get; init; }
    public string Status { get; init; } = OccurrenceStatus.Open;
    public DateTimeOffset? DoneAt { get; init; }
    public string? DoneBy { get; init; }
}

public sealed record Board(string Id, string Name, string Role);

/// <summary>A board member. Name is the person's own profile name once they have one, else the name they were invited under.</summary>
public sealed record Member(string Phone, string Name, string Role, string? Photo, string? AddedBy, DateTimeOffset? AddedAt);

/// <summary>All Recur knows about a person: phone, name and an optional photo (app path of profilepic/{phone}.jpg).</summary>
public sealed record Profile(string Phone, string Name, string? Photo);

public static class Roles
{
    /// <summary>Manages members and the board itself, and edits tasks.</summary>
    public const string Owner = "owner";
    /// <summary>Adds, edits and completes tasks.</summary>
    public const string Editor = "editor";
    /// <summary>Reads the board; can complete tasks assigned to them.</summary>
    public const string Viewer = "viewer";
    public static readonly IReadOnlySet<string> All = new HashSet<string> { Owner, Editor, Viewer };
    public static bool CanEdit(string? role) => role is Owner or Editor;
}

public static class Categories
{
    public const string Compliance = "compliance";
    public const string Renewal = "renewal";
    public const string Payment = "payment";
    public const string Maintenance = "maintenance";
    /// <summary>Birthdays, anniversaries and other household or personal reminders.</summary>
    public const string Personal = "personal";
    public static readonly IReadOnlySet<string> All = new HashSet<string> { Compliance, Renewal, Payment, Maintenance, Personal };
}

public static class Frequencies
{
    public const string Once = "once";
    public const string Weekly = "weekly";
    public const string Monthly = "monthly";
    public const string Annual = "annual";
    public static readonly IReadOnlySet<string> All = new HashSet<string> { Once, Weekly, Monthly, Annual };
}

public static class OccurrenceStatus
{
    public const string Open = "open";
    public const string Done = "done";
}

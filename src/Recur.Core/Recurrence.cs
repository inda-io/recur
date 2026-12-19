namespace Recur.Core;

/// <summary>
/// Expands a task into due dates. Must match wwwroot/recur.js, which the entry screen
/// uses to preview dates before saving.
/// </summary>
public static class Recurrence
{
    /// <summary>How many months ahead the build job schedules, counted after the current month.</summary>
    public const int HorizonMonths = 18;

    /// <summary>
    /// Last day scheduled: the end of the month <see cref="HorizonMonths"/> after today's month
    /// (December 2026 → 30 June 2028). The build job runs monthly, so at least 17 months are always scheduled.
    /// </summary>
    public static DateOnly Horizon(DateOnly today) =>
        new DateOnly(today.Year, today.Month, 1).AddMonths(HorizonMonths + 1).AddDays(-1);

    public static IEnumerable<DateOnly> Occurrences(TaskDef t, DateOnly from, DateOnly to)
    {
        if (t.Frequency == Frequencies.Once)
        {
            if (t.StartDate >= from && t.StartDate <= to) yield return t.StartDate;
            yield break;
        }
        var start = t.StartDate > from ? t.StartDate : from;
        var end = t.EndDate is { } e && e < to ? e : to;
        if (start > end) yield break;
        int n = Math.Max(1, t.Interval);
        var s0 = t.StartDate;

        switch (t.Frequency)
        {
            case Frequencies.Weekly:
            {
                var first = s0.AddDays(((t.Weekday - (int)s0.DayOfWeek) % 7 + 7) % 7);
                int step = 7 * n;
                int k = first < start ? (start.DayNumber - first.DayNumber + step - 1) / step : 0;
                for (var d = first.AddDays(k * step); d <= end; d = d.AddDays(step)) yield return d;
                break;
            }
            case Frequencies.Monthly:
            {
                int idx = Math.Max(0, (start.Year - s0.Year) * 12 + start.Month - s0.Month);
                idx = (idx + n - 1) / n * n;
                var anchor = new DateOnly(s0.Year, s0.Month, 1);
                for (; ; idx += n)
                {
                    var m = anchor.AddMonths(idx);
                    int dim = DateTime.DaysInMonth(m.Year, m.Month);
                    var d = new DateOnly(m.Year, m.Month, t.Day == 0 || t.Day > dim ? dim : t.Day);
                    if (d > end) break;
                    if (d >= start) yield return d;
                }
                break;
            }
            case Frequencies.Annual:
            {
                int yi = Math.Max(0, start.Year - s0.Year);
                yi = (yi + n - 1) / n * n;
                for (; ; yi += n)
                {
                    int y = s0.Year + yi;
                    if (y > DateOnly.MaxValue.Year) break;
                    var d = new DateOnly(y, t.Month, Math.Min(t.Day, DateTime.DaysInMonth(y, t.Month)));
                    if (d > end) break;
                    if (d >= start) yield return d;
                }
                break;
            }
        }
    }

    /// <summary>Returns the problems with a task, or an empty list when it can be saved.</summary>
    public static List<string> Validate(TaskDef t)
    {
        var errors = new List<string>();
        if (string.IsNullOrWhiteSpace(t.Title)) errors.Add("Give the task a name.");
        else if (t.Title.Length > 200) errors.Add("Keep the task name under 200 characters.");
        if (!Categories.All.Contains(t.Category)) errors.Add("Pick a category.");
        if (!Frequencies.All.Contains(t.Frequency)) errors.Add("Pick one time, weekly, monthly or yearly.");
        if (t.Interval is < 1 or > 52) errors.Add("Repeat every 1 to 52 periods.");
        if (t.StartDate == default) errors.Add(t.Frequency == Frequencies.Once ? "Pick the due date." : "Pick a start date.");
        if (t.Frequency != Frequencies.Once && t.EndDate is { } e && e < t.StartDate) errors.Add("The end date must be on or after the start date.");
        switch (t.Frequency)
        {
            case Frequencies.Weekly when t.Weekday is < 0 or > 6:
                errors.Add("Pick a day of the week."); break;
            case Frequencies.Monthly when t.Day is < 0 or > 31:
                errors.Add("Pick a day of the month."); break;
            case Frequencies.Annual when t.Month is < 1 or > 12 || t.Day is < 1 or > 31:
                errors.Add("Pick a month and day."); break;
        }
        if ((t.Notes?.Length ?? 0) > 2000) errors.Add("Keep notes under 2,000 characters.");
        return errors;
    }
}

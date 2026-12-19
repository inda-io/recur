namespace Recur.Core;

/// <summary>"Today" in the organisation's time zone (India by default), not the server's.</summary>
public sealed class RecurClock(TimeProvider time, TimeZoneInfo zone)
{
    public static RecurClock ForZone(string? zoneId) =>
        new(TimeProvider.System, TimeZoneInfo.FindSystemTimeZoneById(string.IsNullOrWhiteSpace(zoneId) ? "Asia/Kolkata" : zoneId));

    public DateOnly Today => DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(time.GetUtcNow(), zone).DateTime);
    public DateTimeOffset Now => time.GetUtcNow();
}

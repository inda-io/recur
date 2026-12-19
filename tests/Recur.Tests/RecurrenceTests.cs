using Recur.Core;

namespace Recur.Tests;

public class RecurrenceTests
{
    private static DateOnly D(string s) => DateOnly.Parse(s);
    private static string[] Run(TaskDef t, string from, string to) =>
        Recurrence.Occurrences(t, D(from), D(to)).Select(d => d.ToString("yyyy-MM-dd")).ToArray();

    [Fact]
    public void Monthly_clamps_31st_to_month_end()
    {
        var t = new TaskDef { Frequency = "monthly", Day = 31, StartDate = D("2027-01-01") };
        Assert.Equal(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"], Run(t, "2027-01-01", "2027-04-30"));
    }

    [Fact]
    public void Monthly_last_day_handles_leap_year()
    {
        var t = new TaskDef { Frequency = "monthly", Day = 0, StartDate = D("2028-01-01") };
        Assert.Equal(["2028-01-31", "2028-02-29", "2028-03-31"], Run(t, "2028-01-01", "2028-03-31"));
    }

    [Fact]
    public void Quarterly_keeps_its_anchor_month_when_window_starts_later()
    {
        // Advance tax: 15 Jun, Sep, Dec, Mar.
        var t = new TaskDef { Frequency = "monthly", Interval = 3, Day = 15, StartDate = D("2025-06-01") };
        Assert.Equal(["2026-12-15", "2027-03-15", "2027-06-15"], Run(t, "2026-11-01", "2027-07-31"));
    }

    [Fact]
    public void Monthly_skips_a_due_day_before_the_start_date()
    {
        var t = new TaskDef { Frequency = "monthly", Day = 10, StartDate = D("2027-01-20") };
        Assert.Equal(["2027-02-10", "2027-03-10"], Run(t, "2027-01-01", "2027-03-31"));
    }

    [Fact]
    public void Fortnightly_steps_from_first_matching_weekday()
    {
        // 2026-12-18 is a Friday; first Monday is 21 Dec.
        var t = new TaskDef { Frequency = "weekly", Interval = 2, Weekday = 1, StartDate = D("2026-12-18") };
        Assert.Equal(["2027-01-04", "2027-01-18", "2027-02-01"], Run(t, "2026-12-30", "2027-02-10"));
    }

    [Fact]
    public void Weekly_on_same_weekday_as_start_includes_start()
    {
        var t = new TaskDef { Frequency = "weekly", Weekday = 5, StartDate = D("2026-12-18") };
        Assert.Equal(["2026-12-18", "2026-12-25"], Run(t, "2026-12-01", "2026-12-31"));
    }

    [Fact]
    public void Annual_29_Feb_falls_back_to_28th()
    {
        var t = new TaskDef { Frequency = "annual", Month = 2, Day = 29, StartDate = D("2027-01-01") };
        Assert.Equal(["2027-02-28", "2028-02-29", "2029-02-28"], Run(t, "2027-01-01", "2029-12-31"));
    }

    [Fact]
    public void Every_two_years_counts_from_start_year()
    {
        var t = new TaskDef { Frequency = "annual", Interval = 2, Month = 3, Day = 15, StartDate = D("2025-01-01") };
        Assert.Equal(["2027-03-15", "2029-03-15"], Run(t, "2026-01-01", "2030-01-01"));
    }

    [Fact]
    public void End_date_stops_the_series()
    {
        var t = new TaskDef { Frequency = "monthly", Day = 5, StartDate = D("2027-01-01"), EndDate = D("2027-03-04") };
        Assert.Equal(["2027-01-05", "2027-02-05"], Run(t, "2027-01-01", "2027-12-31"));
    }

    [Fact]
    public void One_time_task_yields_its_date_only_inside_the_window()
    {
        var t = new TaskDef { Frequency = "once", StartDate = D("2027-02-10"), EndDate = D("2027-01-01") };
        Assert.Equal(["2027-02-10"], Run(t, "2027-01-01", "2027-12-31"));
        Assert.Empty(Run(t, "2027-03-01", "2027-12-31"));
    }

    [Fact]
    public void One_time_task_ignores_end_date_in_validation()
    {
        var errors = Recurrence.Validate(new TaskDef { Title = "x", Frequency = "once", StartDate = D("2027-02-10"), EndDate = D("2027-01-01") });
        Assert.Empty(errors);
    }

    [Theory]
    [InlineData("2026-12-18", "2028-06-30")]
    [InlineData("2027-01-01", "2028-07-31")]
    [InlineData("2027-08-31", "2029-02-28")]
    public void Horizon_is_end_of_month_18_months_out(string today, string expected) =>
        Assert.Equal(D(expected), Recurrence.Horizon(D(today)));

    [Fact]
    public void Validate_reports_missing_title_and_bad_end_date()
    {
        var errors = Recurrence.Validate(new TaskDef { StartDate = D("2027-01-10"), EndDate = D("2027-01-01") });
        Assert.Contains("Give the task a name.", errors);
        Assert.Contains("The end date must be on or after the start date.", errors);
    }
}

public class PhoneTests
{
    [Theory]
    [InlineData("9845012345", "9845012345")]
    [InlineData("+91 98450 12345", "9845012345")]
    [InlineData("091-98450-12345", null)]
    [InlineData("098450 12345", "9845012345")]
    [InlineData("919845012345", "9845012345")]
    [InlineData("5845012345", null)]
    [InlineData("98450", null)]
    [InlineData("", null)]
    public void Normalize(string input, string? expected) => Assert.Equal(expected, Phone.Normalize(input));
}

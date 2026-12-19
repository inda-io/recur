using Recur.Core;

namespace Recur.Tests;

public class ReminderTests
{
    private static readonly DateOnly Today = new(2026, 12, 19);
    private static Occurrence Item(string title, int daysFromToday) => new() { Title = title, Date = Today.AddDays(daysFromToday), TaskId = title };

    [Fact]
    public void Due_today_only()
    {
        var m = Reminders.Compose([Item("GSTR-3B filing", 0)], Today);
        Assert.Equal("1 task due today", m.Title);
        Assert.Equal("GSTR-3B filing", m.Body);
    }

    [Fact]
    public void Due_and_overdue_lists_oldest_first_and_counts_the_rest()
    {
        var m = Reminders.Compose([Item("Rent", 0), Item("Lift AMC", -3), Item("Water bill", -1), Item("TDS", 0), Item("PF", 0)], Today);
        Assert.Equal("3 due today, 2 overdue", m.Title);
        Assert.Equal("Lift AMC, Water bill, Rent and 2 more", m.Body);
    }

    [Fact]
    public void Overdue_only()
    {
        Assert.Equal("2 tasks overdue", Reminders.Compose([Item("A", -2), Item("B", -5)], Today).Title);
    }
}

namespace Recur.Core;

/// <summary>Writes due dates ahead of time and archives past years. Used by the web app on save and by Recur.Jobs.</summary>
public sealed class Scheduler(RecurStore store, RecurClock clock)
{
    /// <summary>
    /// Brings one task's due dates in line with its rule, from today (or a one-time task's own date,
    /// if earlier, so it shows as overdue) to the horizon: adds missing dates, refreshes copied fields,
    /// and removes open dates the rule no longer produces. Dates already marked done are never removed.
    /// </summary>
    public async Task<int> BuildTaskAsync(string boardId, TaskDef task, CancellationToken ct = default)
    {
        var today = clock.Today;
        var from = task.Frequency == Frequencies.Once && task.StartDate < today ? task.StartDate : today;
        var want = Recurrence.Occurrences(task, from, Recurrence.Horizon(today)).ToHashSet();
        var existing = await store.GetTaskOccurrencesAsync(boardId, task.Id, task.Frequency == Frequencies.Once ? null : today, ct);
        var stale = existing.Where(o => !want.Contains(o.Date) && o.Status != OccurrenceStatus.Done).Select(o => o.Date);
        await store.DeleteOccurrencesAsync(boardId, task.Id, stale, ct);
        await store.UpsertOccurrencesAsync(boardId, task, want, ct);
        return want.Count;
    }

    /// <summary>After a task is deleted: removes its open due dates; done ones stay as history.</summary>
    public async Task RemoveTaskAsync(string boardId, string taskId, CancellationToken ct = default)
    {
        var open = (await store.GetTaskOccurrencesAsync(boardId, taskId, null, ct))
            .Where(o => o.Status != OccurrenceStatus.Done).Select(o => o.Date);
        await store.DeleteOccurrencesAsync(boardId, taskId, open, ct);
    }

    /// <summary>The monthly job: rolls every recurring task of every board forward to the horizon.</summary>
    public async Task<(int Boards, int Tasks, int Dates)> BuildAllAsync(Action<string>? log = null, CancellationToken ct = default)
    {
        int boards = 0, tasks = 0, dates = 0;
        foreach (var boardId in await store.ListBoardIdsAsync(ct))
        {
            boards++;
            foreach (var task in await store.GetTasksAsync(boardId, ct))
            {
                if (task.Frequency == Frequencies.Once) continue; // written when saved; nothing to roll forward
                dates += await BuildTaskAsync(boardId, task, ct);
                tasks++;
            }
            log?.Invoke($"Built {boardId}");
        }
        return (boards, tasks, dates);
    }

    /// <summary>The yearly job: moves due dates from before this year into the archive table.</summary>
    public async Task<int> ArchiveAsync(Action<string>? log = null, CancellationToken ct = default)
    {
        int year = clock.Today.Year, moved = 0;
        foreach (var boardId in await store.ListBoardIdsAsync(ct))
        {
            var n = await store.ArchiveOccurrencesAsync(boardId, year, ct);
            moved += n;
            log?.Invoke($"Archived {n} rows of {boardId}");
        }
        return moved;
    }
}

# Recur – data model (Azure Storage)

Code: `src/Recur.Core/RecurStore.cs` (Azure.Data.Tables) and `PhotoStore.cs` (Azure.Storage.Blobs).
One storage account, connection string in the `RecurStore` setting.

## What Recur knows about people

A mobile number (from inda.id), a name, and optionally a profile picture. Nothing else.

## Tables

| Table               | PartitionKey        | Holds                                           |
|---------------------|---------------------|-------------------------------------------------|
| `RecurSettings`     | board id            | The board and its members                       |
| `RecurTaskMaster`   | board id            | Tasks and their repeat rules                    |
| `RecurTasks`        | board id            | Due dates (written by the build, ticked off by people) |
| `RecurTasksArchive` | `{board id}|{year}` | Due dates from past years                       |
| `RecurUsers`        | 10-digit phone      | The person's profile and the boards they're on  |

Each table holds one kind of row, so row keys need no type prefix. Due dates are many rows written by
the job, read by date range and archived each year; boards, members and tasks are few rows that people edit.

### RecurSettings rows

| RowKey                         | Entity        | Written by                          |
|--------------------------------|---------------|-------------------------------------|
| `board`                        | Board         | Name, CreatedBy, CreatedAt          |
| `mem|{phone}`                  | Member        | People drawer: Name (as invited), Role, AddedBy, AddedAt |

### RecurTaskMaster rows

RowKey = task id. One row per task, written by the task form (fields below).

### RecurTasks rows

| RowKey                         | Entity        | Written by                          |
|--------------------------------|---------------|-------------------------------------|
| `{yyyy-MM-dd}|{taskId}`        | Due date      | Build job, and on every task save   |

Due-date keys start with an ISO date, so a date range is a row-key range:

```
PartitionKey eq 'd56b9e3eb0d6' and RowKey ge '2026-12-01' and RowKey lt '2027-12-01'
```

### RecurUsers rows

| RowKey               | Holds                                                         |
|----------------------|---------------------------------------------------------------|
| `profile`            | Name; PhotoVersion (ticks) when a picture exists              |
| `board|{board id}`   | BoardName, Role – the person's board list, and the access check behind every `/api/boards/{id}` call |
| `push|{installation id}` | A browser with notifications on (AddedAt); the morning reminder goes to these phones |

Inviting a phone writes `mem|{phone}` in the board and `board|{id}` under the phone; both carry the role.
Renaming a board updates every member's `BoardName` copy.

### Task (RecurTaskMaster)

| Property    | Type   | Notes                                                 |
|-------------|--------|-------------------------------------------------------|
| Title       | string |                                                       |
| Category    | string | compliance, renewal, payment, maintenance             |
| Frequency   | string | once, weekly, monthly, annual                         |
| Interval    | int    | every N weeks / months / years (1 = every)            |
| Weekday     | int    | weekly only, 0 = Sunday                               |
| Day         | int    | monthly: 1–31, 0 = last day; annual: day of month     |
| Month       | int    | annual only, 1–12                                     |
| StartDate   | string | yyyy-MM-dd; anchors the interval; the due date of a one-time task |
| EndDate     | string | optional; not used by one-time tasks                  |
| Assignee    | string | phone of a board member, optional                     |
| Notes       | string | optional                                              |

### Due date (RecurTasks)

| Property  | Type     | Notes                                                    |
|-----------|----------|----------------------------------------------------------|
| TaskId, DueDate | string |                                                  |
| Title, Category, Assignee | string | copied from the task so a range is one query |
| Status    | string   | `done`; missing means open                               |
| DoneAt, DoneBy | datetime, string | who ticked it off                           |

The build writes with **merge**: it refreshes copied fields but never touches Status.

## Roles

| Role   | Can                                                                    |
|--------|------------------------------------------------------------------------|
| owner  | everything: rename/delete the board, invite, change roles, remove people, edit tasks |
| editor | add, edit, delete and tick off tasks                                   |
| viewer | see the board; tick off tasks assigned to them                         |

Anyone can leave a board. A board always keeps at least one owner. Non-members get 404, not 403.

## Profile pictures (Blob Storage)

Container `profilepic` (private), blob `{phone}.jpg`: a 256px square JPEG, cropped and resized in the
browser before upload. The app serves it at `/profilepic/{phone}.jpg?v={PhotoVersion}` only to the person
and to people who share a board with them.

## Scheduling

- **Horizon:** the end of the month 18 months after the current month (December 2026 → 30 June 2028).
- **On save:** a task's due dates from today to the horizon are rebuilt; open dates the rule no longer
  produces are deleted, done dates kept. A one-time task is written once, even if its date is past
  (it then shows as overdue). Deleting a task removes its open dates only.
- **Monthly job** (`Recur.Jobs build`, 1st of each month): rolls every recurring task forward.
- **Yearly job** (`Recur.Jobs archive`, January): moves past years' due dates to `RecurTasksArchive`.
- **`Recur.Jobs migrate`** (one-off): moves task rows to `RecurTaskMaster` and drops the old `def|`/`occ|`
  key prefixes in `RecurTasks` and the archive. Safe to run again.

"Today" is in `Recur:TimeZone` (default `Asia/Kolkata`).

## Notifications (Azure Notification Hubs)

Web push only. Namespace `recur-inda`, hub `recur` (Free tier), holding the VAPID key pair; the public key is
in `Push:VapidPublicKey`, the private key only in the hub. Each browser that turns notifications on becomes a
hub installation `{phone}-{device id}` tagged `phone:{phone}`, plus a `push|…` row in `RecurUsers`.

| Sent when                          | To                                                         |
|------------------------------------|------------------------------------------------------------|
| A task is assigned to someone else | the assignee (`phone:{phone}`)                             |
| 08:00 IST daily (`Recur.Jobs remind`) | each person with notifications on: what's due today or overdue (last 30 days) that is assigned to them, or unassigned on a board they can edit |

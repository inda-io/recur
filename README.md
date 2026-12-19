# Recur

Shared task boards for routine, recurring obligations: AMC renewals, compliance filings, bill
payments. Anyone can start boards and invite people by mobile number to view or collaborate.
Tasks repeat weekly, monthly or yearly, or happen once, and can be assigned to a board member.
Desktop shows the whole year; phones show one month at a time, swiped left and right. It installs as an
app (PWA) and can send web push notifications: a morning reminder and assignment notices.

People sign in with their mobile number through [inda.id](https://inda.id). Recur stores only
their phone, name and an optional profile picture.

## Layout

| Path                  | What                                                                  |
|-----------------------|-----------------------------------------------------------------------|
| `src/Recur.Core`      | Repeat rules, Azure Tables store, blob photo store, scheduler         |
| `src/Recur.Web`       | ASP.NET Core (.NET 10) API + SPA in `wwwroot`, sign-in via Inda.Rp    |
| `src/Recur.Jobs`      | Console: `build` (monthly), `archive` (yearly), `seed` (demo data)    |
| `tests/Recur.Tests`   | Repeat rule and phone tests                                           |
| `ux/`                 | Trial UX (early prototype on an in-browser mock)                      |

Storage design and roles: [DATA_MODEL.md](DATA_MODEL.md).

## Storage connection

Both apps read the connection string from the `RecurStore` setting. Keep it in user-secrets (stored
outside the repo, shared by Recur.Web and Recur.Jobs):

```powershell
dotnet user-secrets --project src/Recur.Web set "RecurStore" "DefaultEndpointsProtocol=https;AccountName=...;AccountKey=...;EndpointSuffix=core.windows.net"
```

The secret overrides `appsettings.Development.json`, so a plain `dotnet run` uses that account. To use
[Azurite](https://learn.microsoft.com/azure/storage/common/storage-use-azurite) instead, pass it on the command line:

```powershell
dotnet run --project src/Recur.Web --launch-profile http -- --RecurStore=UseDevelopmentStorage=true
```

In Azure you can drop the connection string and use managed identity: set `Storage:TableEndpoint` and
`Storage:BlobEndpoint`, and grant **Storage Table Data Contributor** and **Storage Blob Data Contributor**.

## Run locally

```powershell
dotnet run --project src/Recur.Jobs -- seed --phone 9845012345 --RecurStore=UseDevelopmentStorage=true
```

```powershell
dotnet run --project src/Recur.Web --launch-profile http -- --RecurStore=UseDevelopmentStorage=true
```

Open http://localhost:5062. With no inda credentials, Development uses a stand-in sign-in page at
`/inda/login` that asks for a mobile number and gives the same claims inda does. The seed creates
one board with an owner (the phone you pass), an editor (99000 11111) and a viewer (98111 22233).

## Sign-in with inda.id

Create an OIDC app in the inda console and register:

| Setting              | Value                                   |
|----------------------|-----------------------------------------|
| Reply URL            | `https://{host}/inda/callback`          |
| Sign-out return URL  | `https://{host}/inda/signed-out`        |

```powershell
dotnet user-secrets --project src/Recur.Web set "Inda:ClientId" "org_...:app_..."
```

```powershell
dotnet user-secrets --project src/Recur.Web set "Inda:ClientSecret" "..."
```

`Inda:Issuer` = `https://beta.inda.io/` tests against inda Beta. Outside Development the app refuses
to start without `Inda:ClientId`.

## Jobs

| Command   | When                 | Does                                                        |
|-----------|----------------------|-------------------------------------------------------------|
| `build`   | 1st of every month   | Schedules recurring tasks to the end of the month 18 months out |
| `archive` | Early January        | Moves past years' due dates to `RecurTasksArchive`          |
| `remind`  | 08:00 IST daily      | Pushes each person what is due today or overdue           |
| `migrate` | Once, if upgrading   | Moves tasks to `RecurTaskMaster` and drops old row-key prefixes |

## Deploy

`.github/workflows/deploy.yml` tests, publishes and deploys `src/Recur.Web` to the Azure web app
`recur-inda` (Linux, .NET 10, https://recur.inda.id) on every push to `main`. `.github/workflows/jobs.yml` runs `build` on
the 1st of every month, and `archive` before it in January.

Secrets for the `production` environment (Settings → Environments → production):

| Secret                          | Value                                                     |
|---------------------------------|-----------------------------------------------------------|
| `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` | Managed identity `recur-deploy`, trusted for this repo's `production` environment (OIDC) |
| `RECUR_STORE`                   | The storage connection string, for the scheduled jobs     |
| `PUSH_CONNECTION`               | Notification Hubs listen/send connection string, for `remind` |

App settings on the web app:

| Setting                                 | Value                                    |
|-----------------------------------------|------------------------------------------|
| `RecurStore`                            | Storage connection string                |
| `Inda__ClientId`, `Inda__ClientSecret`  | The inda.id OIDC app                     |
| `Push__Connection`                      | Notification Hubs (`recur-inda/recur`) listen/send connection string |
| `ASPNETCORE_FORWARDEDHEADERS_ENABLED`   | `true` (sign-in callbacks use https behind App Service) |

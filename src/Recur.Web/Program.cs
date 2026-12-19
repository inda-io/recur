using Inda.Rp;
using Recur.Core;
using Recur.Web;

var builder = WebApplication.CreateBuilder(args);
var config = builder.Configuration;

// ---------------- storage
builder.Services.AddSingleton(_ => StorageFactory.Tables(config["Storage:TableEndpoint"], config["RecurStore"]));
builder.Services.AddSingleton(_ => StorageFactory.Blobs(config["Storage:BlobEndpoint"], config["RecurStore"]));
builder.Services.AddSingleton<RecurStore>();
builder.Services.AddSingleton<PhotoStore>();
builder.Services.AddSingleton(_ => RecurClock.ForZone(config["Recur:TimeZone"]));
builder.Services.AddSingleton<Scheduler>();
// Web push via Azure Notification Hubs; off when Push:Connection is empty.
builder.Services.AddHttpClient();
builder.Services.AddSingleton(sp => new PushHub(sp.GetRequiredService<IHttpClientFactory>().CreateClient("push"),
    config["Push:Connection"], config["Push:Hub"], config["Push:VapidPublicKey"]));

// ---------------- sign-in with inda.id
// Inda:ClientId + Inda:ClientSecret → OIDC (Inda.Rp 2.1). Keep the secret in Key Vault / app settings / user-secrets.
var indaClientId = config["Inda:ClientId"];
var useInda = !string.IsNullOrWhiteSpace(indaClientId);
if (useInda)
{
    var options = new IndaOptions
    {
        ClientId = indaClientId,
        ClientSecret = config["Inda:ClientSecret"],
        SessionLifetime = TimeSpan.FromDays(config.GetValue("Inda:SessionDays", 30)),
    };
    if (config["Inda:Issuer"] is { Length: > 0 } issuer) options.Issuer = new Uri(issuer); // https://beta.inda.io/ to test on Beta
    builder.Services.AddIndaIdentity(options);
    builder.Services.AddControllers(); // Inda.Rp's /inda/login, /inda/logout, /inda/callback
}
else if (builder.Environment.IsDevelopment())
{
    builder.Services.AddDevSignIn();
}
else
{
    throw new InvalidOperationException("Set Inda:ClientId and Inda:ClientSecret for the inda.id OIDC app.");
}
builder.Services.AddAuthorization();
builder.Services.AddProblemDetails();

var app = builder.Build();

await app.Services.GetRequiredService<RecurStore>().EnsureTablesAsync();
await app.Services.GetRequiredService<PhotoStore>().EnsureContainerAsync();

if (!app.Environment.IsDevelopment())
{
    app.UseExceptionHandler();
    app.UseHsts();
}
app.UseDefaultFiles();
app.UseStaticFiles(new StaticFileOptions
{
    // The app shell (HTML, JS, CSS, manifest, service worker) is revalidated on every load, so a deploy
    // reaches people straight away; a 304 keeps it cheap. Icons and fonts keep the default caching.
    OnPrepareResponse = ctx =>
    {
        var ext = Path.GetExtension(ctx.File.Name);
        if (ext is ".html" or ".js" or ".css" or ".webmanifest")
            ctx.Context.Response.Headers.CacheControl = "no-cache";
    },
});
app.UseRouting();
if (useInda) app.UseIndaIdentity(); else app.UseAuthentication();
app.UseAuthorization();

if (useInda) app.MapControllers(); else app.MapDevSignIn();
app.MapRecurApi();
app.MapProfilePhotos();

app.Run();

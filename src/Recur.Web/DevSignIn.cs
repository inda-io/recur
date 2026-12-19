using System.Net;
using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Recur.Core;

namespace Recur.Web;

/// <summary>
/// Stand-in for inda.id on a developer machine with no inda credentials. Serves the same
/// /inda/login and /inda/logout paths and gives the same claims (Identity.Name = 10-digit phone),
/// so the rest of the app can't tell the difference. Program.cs only enables it in Development.
/// </summary>
public static class DevSignIn
{
    public static void AddDevSignIn(this IServiceCollection services) =>
        services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
            .AddCookie(o =>
            {
                o.Cookie.Name = "recur-dev";
                o.LoginPath = "/inda/login";
                o.ExpireTimeSpan = TimeSpan.FromDays(30);
            });

    public static void MapDevSignIn(this WebApplication app)
    {
        app.MapGet("/inda/login", (string? reply_url, string? error) => Results.Content($$"""
            <!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
            <title>Development sign-in</title>
            <style>body{font:15px system-ui;margin:0;display:grid;place-items:center;min-height:100vh;background:#EEF1F4;color:#1B2A38}
            form{background:#fff;padding:28px;border-radius:12px;display:grid;gap:12px;width:min(340px,90vw)}
            h1{font-size:20px;margin:0}p{margin:0;color:#566675;font-size:13px}input,button{font:inherit;padding:9px 10px;border-radius:6px;border:1px solid #DCE2E6}
            button{background:#1B2A38;color:#fff;border:0;cursor:pointer}.e{color:#C62D2D}</style></head><body>
            <form method="post" action="/inda/login">
              <h1>Development sign-in</h1>
              <p>inda.id isn't configured, so this page stands in for it. It only runs in Development.</p>
              {{(error is null ? "" : $"<p class=e>{WebUtility.HtmlEncode(error)}</p>")}}
              <label>Mobile number <input name="phone" inputmode="numeric" autocomplete="tel" placeholder="98450 12345" required autofocus></label>
              <label>Name <input name="name" placeholder="Your name"></label>
              <input type="hidden" name="reply_url" value="{{WebUtility.HtmlEncode(reply_url ?? "/")}}">
              <button>Sign in</button>
            </form></body></html>
            """, "text/html"));

        app.MapPost("/inda/login", async (HttpContext http) =>
        {
            var form = await http.Request.ReadFormAsync();
            var reply = LocalOnly(form["reply_url"]);
            var phone = Phone.Normalize(form["phone"]);
            if (phone is null)
                return Results.Redirect($"/inda/login?error={Uri.EscapeDataString("Enter a 10-digit Indian mobile number.")}&reply_url={Uri.EscapeDataString(reply)}");
            var name = form["name"].ToString().Trim();
            var identity = new ClaimsIdentity([
                new Claim(ClaimTypes.Name, phone),
                new Claim(ClaimTypes.NameIdentifier, phone),
                new Claim(ClaimTypes.GivenName, name.Length > 0 ? name : phone),
            ], CookieAuthenticationDefaults.AuthenticationScheme);
            await http.SignInAsync(new ClaimsPrincipal(identity));
            return Results.Redirect(reply);
        }).DisableAntiforgery();

        app.MapGet("/inda/logout", async (HttpContext http) =>
        {
            await http.SignOutAsync();
            return Results.Redirect("/");
        });
    }

    private static string LocalOnly(string? url) =>
        !string.IsNullOrEmpty(url) && url.StartsWith('/') && !url.StartsWith("//") && !url.StartsWith("/\\") ? url : "/";
}

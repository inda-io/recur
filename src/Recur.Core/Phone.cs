using System.Text.RegularExpressions;

namespace Recur.Core;

/// <summary>Indian mobile numbers, stored as the 10 digits inda.id puts in Identity.Name.</summary>
public static partial class Phone
{
    [GeneratedRegex("^[6-9][0-9]{9}$")]
    private static partial Regex TenDigits();

    /// <summary>Accepts "98450 12345", "+91 98450-12345", "098450 12345"; returns the 10 digits or null.</summary>
    public static string? Normalize(string? input)
    {
        if (string.IsNullOrWhiteSpace(input)) return null;
        var digits = new string(input.Where(char.IsAsciiDigit).ToArray());
        if (digits.Length == 12 && digits.StartsWith("91")) digits = digits[2..];
        else if (digits.Length == 11 && digits.StartsWith('0')) digits = digits[1..];
        return TenDigits().IsMatch(digits) ? digits : null;
    }
}

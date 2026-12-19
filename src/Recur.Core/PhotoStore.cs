using Azure;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;

namespace Recur.Core;

/// <summary>
/// Profile pictures in Blob Storage: container "profilepic", blob "{phone}.jpg".
/// The container is private; Recur.Web serves /profilepic/{phone}.jpg to people who share a board.
/// </summary>
public sealed class PhotoStore(BlobServiceClient service)
{
    public const string Container = "profilepic";
    public const int MaxBytes = 300 * 1024;

    private readonly BlobContainerClient _container = service.GetBlobContainerClient(Container);

    public static string BlobName(string phone) => $"{phone}.jpg";

    public Task EnsureContainerAsync(CancellationToken ct = default) =>
        _container.CreateIfNotExistsAsync(PublicAccessType.None, cancellationToken: ct);

    /// <summary>Stores a JPEG. Returns false when the bytes are not a JPEG or are too large.</summary>
    public async Task<bool> SaveAsync(string phone, byte[] jpeg, CancellationToken ct = default)
    {
        if (jpeg.Length is 0 or > MaxBytes || jpeg is not [0xFF, 0xD8, 0xFF, ..]) return false;
        await _container.GetBlobClient(BlobName(phone)).UploadAsync(new BinaryData(jpeg), new BlobUploadOptions
        {
            HttpHeaders = new BlobHttpHeaders { ContentType = "image/jpeg", CacheControl = "private, max-age=86400" },
        }, ct);
        return true;
    }

    public async Task<Stream?> OpenAsync(string phone, CancellationToken ct = default)
    {
        try { return await _container.GetBlobClient(BlobName(phone)).OpenReadAsync(cancellationToken: ct); }
        catch (RequestFailedException e) when (e.Status == 404) { return null; }
    }

    public Task DeleteAsync(string phone, CancellationToken ct = default) =>
        _container.GetBlobClient(BlobName(phone)).DeleteIfExistsAsync(cancellationToken: ct);
}

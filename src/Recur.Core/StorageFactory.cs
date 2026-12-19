using Azure.Data.Tables;
using Azure.Identity;
using Azure.Storage.Blobs;

namespace Recur.Core;

/// <summary>
/// One storage account for tables and blobs. Either the RecurStore connection string ("UseDevelopmentStorage=true"
/// for Azurite), or Storage:TableEndpoint + Storage:BlobEndpoint signed in with managed identity / DefaultAzureCredential.
/// </summary>
public static class StorageFactory
{
    public static TableServiceClient Tables(string? tableEndpoint, string? connectionString) =>
        !string.IsNullOrWhiteSpace(tableEndpoint) ? new TableServiceClient(new Uri(tableEndpoint), new DefaultAzureCredential())
        : !string.IsNullOrWhiteSpace(connectionString) ? new TableServiceClient(connectionString)
        : throw new InvalidOperationException("Set the RecurStore connection string, or Storage:TableEndpoint for managed identity.");

    public static BlobServiceClient Blobs(string? blobEndpoint, string? connectionString) =>
        !string.IsNullOrWhiteSpace(blobEndpoint) ? new BlobServiceClient(new Uri(blobEndpoint), new DefaultAzureCredential())
        : !string.IsNullOrWhiteSpace(connectionString) ? new BlobServiceClient(connectionString)
        : throw new InvalidOperationException("Set the RecurStore connection string, or Storage:BlobEndpoint for managed identity.");
}

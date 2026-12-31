using System.Net;
using System.Runtime.CompilerServices;
using Amazon.Runtime;
using Amazon.S3;
using Amazon.S3.Model;
using Microsoft.Extensions.Logging;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Media;

/// <summary>A stored rendition: its key, the image it belongs to (from the key) and its last change.</summary>
public sealed record StoredObject(string Key, Guid Image, DateTimeOffset Modified);

/// <summary>
/// Object storage for photographs: an S3-compatible bucket (Garage) in deployments. Failures surface as
/// "infrastructure unavailable" and are logged without credentials.
/// </summary>
public interface IMediaStore
{
    Task PutAsync(string key, byte[] bytes, CancellationToken cancellationToken);

    /// <summary>The object's bytes, or null when it does not exist.</summary>
    Task<byte[]?> GetAsync(string key, CancellationToken cancellationToken);

    /// <summary>Every stored catalog rendition, streamed. Keys that do not follow the catalog layout are skipped.</summary>
    IAsyncEnumerable<StoredObject> ListAsync(CancellationToken cancellationToken);

    /// <summary>
    /// Best effort: failures are logged and leave an orphaned object behind (for the sweep), never a dangling
    /// database reference.
    /// </summary>
    Task DeleteQuietlyAsync(IReadOnlyCollection<string> keys, CancellationToken cancellationToken);
}

/// <summary>Where the photograph bucket is and how to reach it (legacy <c>catalog_config.rs</c>).</summary>
public sealed record S3Settings(Uri Endpoint, string Region, string Bucket, string AccessKeyId, string SecretAccessKey)
{
    /// <summary>How often the SDK repeats a failed request. Every request is idempotent: a key is written with one content only.</summary>
    public const int Retries = 2;

    /// <summary>How long one attempt waits for a store that accepts connections and stays silent.</summary>
    public TimeSpan AttemptTimeout { get; init; } = TimeSpan.FromSeconds(8);

    /// <summary>
    /// How long a put or a delete takes with all its attempts. The attempts alone are no limit: on a busy machine the SDK
    /// was seen to send one of them twice. An upload puts its renditions side by side and, when it fails, deletes them side
    /// by side, so its calls end within twice this time and the answer still reaches the browser, which waits two minutes.
    /// </summary>
    public TimeSpan CallTimeout { get; init; } = TimeSpan.FromSeconds(25);

    /// <summary>Plain HTTP is accepted only for a loopback endpoint such as local Garage.</summary>
    public static (Uri Endpoint, bool AllowHttp) ParseEndpoint(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        var separator = value.IndexOf("://", StringComparison.Ordinal);
        if (separator < 0)
        {
            throw new InvalidOperationException("VIETSTAR_S3_ENDPOINT must be an http(s) URL");
        }
        var scheme = value[..separator];
        var rest = value[(separator + 3)..];
        var hostEnd = rest.IndexOfAny(['/', ':']);
        var host = hostEnd < 0 ? rest : rest[..hostEnd];
        var loopback = host == "localhost" || (IPAddress.TryParse(host, out var address) && IPAddress.IsLoopback(address));
        return scheme switch
        {
            "https" when Uri.TryCreate(value, UriKind.Absolute, out var uri) => (uri, false),
            "http" when loopback && Uri.TryCreate(value, UriKind.Absolute, out var uri) => (uri, true),
            _ => throw new InvalidOperationException("VIETSTAR_S3_ENDPOINT must use https unless it is a loopback address"),
        };
    }

    public override string ToString() => $"S3Settings {{ Endpoint = {Endpoint}, Region = {Region}, Bucket = {Bucket} }}";
}

internal sealed partial class S3MediaStore(S3Settings settings, ILogger<S3MediaStore> logger) : IMediaStore, IDisposable
{
    private const int Page = 1000;

    private readonly AmazonS3Client _client = new(
        new BasicAWSCredentials(settings.AccessKeyId, settings.SecretAccessKey),
        new AmazonS3Config
        {
            ServiceURL = settings.Endpoint.ToString(),
            AuthenticationRegion = settings.Region,
            ForcePathStyle = true,
            // Garage and other S3-compatible stores do not all implement the SDK's newer default checksums.
            RequestChecksumCalculation = RequestChecksumCalculation.WHEN_REQUIRED,
            ResponseChecksumValidation = ResponseChecksumValidation.WHEN_REQUIRED,
            MaxErrorRetry = S3Settings.Retries,
            Timeout = settings.AttemptTimeout,
        });

    public async Task PutAsync(string key, byte[] bytes, CancellationToken cancellationToken)
    {
        try
        {
            using var body = new MemoryStream(bytes, writable: false);
            await WithinCallTimeoutAsync(token => _client.PutObjectAsync(new PutObjectRequest
            {
                BucketName = settings.Bucket,
                Key = key,
                InputStream = body,
                ContentType = key.EndsWith(".webp", StringComparison.Ordinal) ? "image/webp" : "image/jpeg",
                UseChunkEncoding = false,
                AutoCloseStream = false,
            }, token), cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (IsStorageFailure(error))
        {
            throw Unavailable(error);
        }
    }

    public async Task<byte[]?> GetAsync(string key, CancellationToken cancellationToken)
    {
        try
        {
            using var response = await _client.GetObjectAsync(settings.Bucket, key, cancellationToken).ConfigureAwait(false);
            if (response.ContentLength is > 0 and < int.MaxValue)
            {
                // The object's length is known: read it into the array that is returned, not through a second one.
                var bytes = new byte[response.ContentLength];
                await response.ResponseStream.ReadExactlyAsync(bytes, cancellationToken).ConfigureAwait(false);
                return bytes;
            }
            using var buffer = new MemoryStream();
            await response.ResponseStream.CopyToAsync(buffer, cancellationToken).ConfigureAwait(false);
            return buffer.ToArray();
        }
        catch (AmazonS3Exception error) when (error.StatusCode == HttpStatusCode.NotFound || error.ErrorCode == "NoSuchKey")
        {
            return null;
        }
        catch (Exception error) when (IsStorageFailure(error))
        {
            throw Unavailable(error);
        }
    }

    public async IAsyncEnumerable<StoredObject> ListAsync([EnumeratorCancellation] CancellationToken cancellationToken)
    {
        string? token = null;
        do
        {
            ListObjectsV2Response response;
            try
            {
                response = await _client.ListObjectsV2Async(new ListObjectsV2Request
                {
                    BucketName = settings.Bucket,
                    Prefix = ImageKeys.Prefix + "/",
                    MaxKeys = Page,
                    ContinuationToken = token,
                }, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception error) when (IsStorageFailure(error))
            {
                throw Unavailable(error);
            }
            foreach (var entry in response.S3Objects ?? [])
            {
                if (ImageKeys.ImageOf(entry.Key) is { } image)
                {
                    var modified = entry.LastModified is { } at
                        ? new DateTimeOffset(DateTime.SpecifyKind(at.ToUniversalTime(), DateTimeKind.Utc))
                        : DateTimeOffset.MinValue;
                    yield return new StoredObject(entry.Key, image, modified);
                }
            }
            token = response.IsTruncated == true ? response.NextContinuationToken : null;
        }
        while (token is not null);
    }

    public async Task DeleteQuietlyAsync(IReadOnlyCollection<string> keys, CancellationToken cancellationToken)
    {
        foreach (var key in keys)
        {
            try
            {
                await WithinCallTimeoutAsync(token => _client.DeleteObjectAsync(settings.Bucket, key, token), cancellationToken).ConfigureAwait(false);
            }
            catch (AmazonS3Exception error) when (error.StatusCode == HttpStatusCode.NotFound)
            {
                // Already gone: deleting an object is idempotent.
            }
            catch (Exception error) when (IsStorageFailure(error))
            {
                LogDeleteFailed(logger, key, error.GetType().Name);
            }
        }
    }

    public void Dispose() => _client.Dispose();

    private async Task WithinCallTimeoutAsync(Func<CancellationToken, Task> call, CancellationToken cancellationToken)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        limit.CancelAfter(settings.CallTimeout);
        try
        {
            await call(limit.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException error) when (!cancellationToken.IsCancellationRequested)
        {
            throw new TimeoutException("The object store did not answer in time.", error);
        }
    }

    private static bool IsStorageFailure(Exception error) =>
        error is AmazonServiceException or AmazonClientException or HttpRequestException or IOException
            or TimeoutException or TaskCanceledException { CancellationToken.IsCancellationRequested: false };

    private VietstarException Unavailable(Exception error)
    {
        LogStorageFailed(logger, error.GetType().Name, (error as AmazonServiceException)?.ErrorCode);
        return new VietstarException(ErrorCode.Infrastructure, "catalog media storage operation failed", error);
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "catalog media storage operation failed ({ErrorType}, {ErrorCode})")]
    private static partial void LogStorageFailed(ILogger logger, string errorType, string? errorCode);

    [LoggerMessage(Level = LogLevel.Warning, Message = "catalog media object {Key} could not be deleted ({ErrorType})")]
    private static partial void LogDeleteFailed(ILogger logger, string key, string errorType);
}

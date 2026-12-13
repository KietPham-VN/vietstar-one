//! Product photograph processing and object storage.
//!
//! Uploads are decoded with bounded dimensions and memory, rotated upright
//! from their EXIF orientation, flattened onto white and re-encoded as two
//! JPEG variants. The original bytes are never stored, so camera metadata
//! such as GPS position is discarded and no uploaded file is served as-is.

use bytes::Bytes;
use image::{
    DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, RgbImage,
    codecs::jpeg::JpegEncoder, imageops::FilterType,
};
use object_store::{ObjectStore, ObjectStoreExt, PutPayload, path::Path};
use sha2::{Digest, Sha256};
use std::{io::Cursor, sync::Arc};
use uuid::Uuid;
use vietstar_application::ApplicationError;

/// Largest accepted upload.
pub const MAX_UPLOAD_BYTES: usize = 10 * 1024 * 1024;
/// Shortest accepted side of an upload, in pixels.
pub const MIN_DIMENSION: u32 = 200;
const MAX_DIMENSION: u32 = 12_000;
/// Largest accepted decoded image (50 megapixels), checked from the header
/// before any pixel is decoded. Bounds peak memory to a few hundred MiB.
pub const MAX_PIXELS: u64 = 50_000_000;
const MAX_DECODE_BYTES: u64 = 512 * 1024 * 1024;
const DISPLAY_EDGE: u32 = 1600;
const THUMBNAIL_EDGE: u32 = 480;
const JPEG_QUALITY: u8 = 85;

/// The two stored renditions of a product photograph.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Variant {
    Display,
    Thumbnail,
}

impl Variant {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "display" => Some(Self::Display),
            "thumbnail" => Some(Self::Thumbnail),
            _ => None,
        }
    }

    pub const fn code(self) -> &'static str {
        match self {
            Self::Display => "display",
            Self::Thumbnail => "thumbnail",
        }
    }

    /// The public path of a photograph variant, which the server's HTTP
    /// listener serves; the API, the website and the router share it.
    pub fn path(self, image: Uuid) -> String {
        format!("/media/catalog/{image}/{}", self.code())
    }
}

#[derive(Debug, Clone)]
pub struct ProcessedImage {
    pub display: Bytes,
    pub thumbnail: Bytes,
    /// Dimensions of the display variant.
    pub width: u32,
    pub height: u32,
    pub source_bytes: usize,
    pub source_sha256: [u8; 32],
}

/// Decodes, validates and re-encodes an upload. CPU-bound; call it from a
/// blocking task.
pub fn process(source: &[u8]) -> Result<ProcessedImage, ApplicationError> {
    if source.is_empty() || source.len() > MAX_UPLOAD_BYTES {
        return Err(ApplicationError::InvalidInput);
    }
    let reader = ImageReader::new(Cursor::new(source))
        .with_guessed_format()
        .map_err(|_| ApplicationError::InvalidInput)?;
    // The format comes from the file's signature, never from a client claim.
    if !matches!(
        reader.format(),
        Some(ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP)
    ) {
        return Err(ApplicationError::InvalidInput);
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DIMENSION);
    limits.max_image_height = Some(MAX_DIMENSION);
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    let mut reader = reader;
    reader.limits(limits);
    let mut decoder = reader
        .into_decoder()
        .map_err(|_| ApplicationError::InvalidInput)?;
    let (width, height) = decoder.dimensions();
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(ApplicationError::InvalidInput);
    }
    let orientation = decoder
        .orientation()
        .map_err(|_| ApplicationError::InvalidInput)?;
    let mut image =
        DynamicImage::from_decoder(decoder).map_err(|_| ApplicationError::InvalidInput)?;
    image.apply_orientation(orientation);
    if image.width().min(image.height()) < MIN_DIMENSION {
        return Err(ApplicationError::InvalidInput);
    }
    // Each step consumes its input, so at most one full-size copy is alive
    // besides the resampler's working buffer. The thumbnail is derived from
    // the display rendition, not from the full-size image again.
    let display = fit(DynamicImage::ImageRgb8(flatten(image)), DISPLAY_EDGE);
    let thumbnail = fit(display.clone(), THUMBNAIL_EDGE);
    Ok(ProcessedImage {
        width: display.width(),
        height: display.height(),
        display: encode(&display)?,
        thumbnail: encode(&thumbnail)?,
        source_bytes: source.len(),
        source_sha256: Sha256::digest(source).into(),
    })
}

/// Composites any transparency onto white, reusing the decoded buffer.
fn flatten(image: DynamicImage) -> RgbImage {
    if !image.color().has_alpha() {
        // No copy when the decoder already produced 8-bit RGB.
        return image.into_rgb8();
    }
    let rgba = image.into_rgba8();
    let (width, height) = rgba.dimensions();
    let mut pixels = rgba.into_raw();
    // Compact RGBA to RGB in place: pixel i is read from 4i before 3i is written.
    for index in 0..pixels.len() / 4 {
        let [r, g, b, a] = [0, 1, 2, 3].map(|offset| pixels[index * 4 + offset]);
        let alpha = u16::from(a);
        let blend = |channel: u8| {
            let value = (u16::from(channel) * alpha + 255 * (255 - alpha) + 127) / 255;
            u8::try_from(value).unwrap_or(u8::MAX)
        };
        pixels[index * 3] = blend(r);
        pixels[index * 3 + 1] = blend(g);
        pixels[index * 3 + 2] = blend(b);
    }
    pixels.truncate(pixels.len() / 4 * 3);
    pixels.shrink_to_fit();
    RgbImage::from_raw(width, height, pixels).unwrap_or_else(|| RgbImage::new(width, height))
}

/// Scales down to fit a square of `edge` pixels; never scales up.
fn fit(image: DynamicImage, edge: u32) -> DynamicImage {
    if image.width() <= edge && image.height() <= edge {
        image
    } else {
        image.resize(edge, edge, FilterType::Lanczos3)
    }
}

fn encode(image: &DynamicImage) -> Result<Bytes, ApplicationError> {
    let mut buffer = Vec::new();
    JpegEncoder::new_with_quality(&mut buffer, JPEG_QUALITY)
        .encode_image(image)
        .map_err(|_| ApplicationError::Internal)?;
    Ok(Bytes::from(buffer))
}

/// Prefix of every catalog object key.
pub const KEY_PREFIX: &str = "catalog/products";

/// Object keys of one image's renditions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageKeys {
    pub display: String,
    pub thumbnail: String,
}

impl ImageKeys {
    pub fn new(product: Uuid, image: Uuid) -> Self {
        let prefix = format!("{KEY_PREFIX}/{product}/{image}");
        Self {
            display: format!("{prefix}/display.jpg"),
            thumbnail: format!("{prefix}/thumbnail.jpg"),
        }
    }
}

/// Object storage for photographs: Garage S3 in deployments, memory in tests.
#[derive(Clone)]
pub struct MediaStore {
    store: Arc<dyn ObjectStore>,
}

impl MediaStore {
    pub fn new(store: Arc<dyn ObjectStore>) -> Self {
        Self { store }
    }

    pub async fn put(&self, key: &str, bytes: Bytes) -> Result<(), ApplicationError> {
        self.store
            .put(&Path::from(key), PutPayload::from_bytes(bytes))
            .await
            .map(|_| ())
            .map_err(storage)
    }

    pub async fn get(&self, key: &str) -> Result<Option<Bytes>, ApplicationError> {
        match self.store.get(&Path::from(key)).await {
            Ok(result) => result.bytes().await.map(Some).map_err(storage),
            Err(object_store::Error::NotFound { .. }) => Ok(None),
            Err(error) => Err(storage(error)),
        }
    }

    /// Every stored rendition, streamed: image ID (from the key) and last
    /// change. Keys that do not follow the catalog layout are skipped.
    pub fn objects(
        &self,
    ) -> impl futures_util::Stream<Item = Result<StoredObject, ApplicationError>> + Send + '_ {
        use futures_util::StreamExt;
        self.store
            .list(Some(&Path::from(KEY_PREFIX)))
            .filter_map(|meta| async move {
                match meta {
                    Err(error) => Some(Err(storage(error))),
                    Ok(meta) => {
                        let key = meta.location.to_string();
                        let image = image_of(&key)?;
                        Some(Ok(StoredObject {
                            key,
                            image,
                            modified: meta.last_modified,
                        }))
                    }
                }
            })
    }

    /// Best effort: failures are logged and leave an orphaned object behind,
    /// never a dangling database reference.
    pub async fn delete_quietly(&self, keys: &[String]) {
        for key in keys {
            match self.store.delete(&Path::from(key.as_str())).await {
                Ok(()) | Err(object_store::Error::NotFound { .. }) => {}
                Err(error) => {
                    tracing::warn!(%key, error = %error, "catalog media object could not be deleted");
                }
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct StoredObject {
    pub key: String,
    pub image: Uuid,
    pub modified: chrono::DateTime<chrono::Utc>,
}

/// `catalog/products/{product}/{image}/{variant}.jpg` → image ID.
fn image_of(key: &str) -> Option<Uuid> {
    let rest = key.strip_prefix(KEY_PREFIX)?.strip_prefix('/')?;
    let mut parts = rest.split('/');
    let (_product, image, file) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || !matches!(file, "display.jpg" | "thumbnail.jpg") {
        return None;
    }
    Uuid::parse_str(image).ok()
}

fn storage(error: object_store::Error) -> ApplicationError {
    tracing::warn!(error = %error, "catalog media storage operation failed");
    ApplicationError::Infrastructure
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageEncoder, Rgba, RgbaImage, codecs::png::PngEncoder};

    fn png(width: u32, height: u32) -> Vec<u8> {
        let image = RgbaImage::from_pixel(width, height, Rgba([24, 61, 50, 0]));
        let mut buffer = Vec::new();
        PngEncoder::new(&mut buffer)
            .write_image(
                image.as_raw(),
                width,
                height,
                image::ExtendedColorType::Rgba8,
            )
            .unwrap();
        buffer
    }

    #[test]
    fn variants_have_one_public_path() {
        let image = Uuid::parse_str("0193b6a0-0000-7000-8000-000000000002").unwrap();
        assert_eq!(
            Variant::Display.path(image),
            "/media/catalog/0193b6a0-0000-7000-8000-000000000002/display"
        );
        for variant in [Variant::Display, Variant::Thumbnail] {
            assert_eq!(Variant::parse(variant.code()), Some(variant));
        }
    }

    #[test]
    fn uploads_are_reencoded_as_bounded_jpeg_variants() {
        let processed = process(&png(2400, 1200)).unwrap();
        assert_eq!((processed.width, processed.height), (1600, 800));
        for variant in [&processed.display, &processed.thumbnail] {
            assert_eq!(image::guess_format(variant).unwrap(), ImageFormat::Jpeg);
        }
        let thumbnail = image::load_from_memory(&processed.thumbnail).unwrap();
        assert_eq!((thumbnail.width(), thumbnail.height()), (480, 240));
        // Fully transparent pixels become white rather than black.
        let pixel = thumbnail.to_rgb8().get_pixel(10, 10).0;
        assert!(pixel.iter().all(|channel| *channel > 245), "{pixel:?}");
    }

    #[test]
    fn camera_metadata_is_not_kept() {
        // A JPEG carrying an Exif segment with a GPS marker.
        let mut jpeg = Vec::new();
        JpegEncoder::new_with_quality(&mut jpeg, 90)
            .encode_image(&DynamicImage::ImageRgb8(RgbImage::new(320, 240)))
            .unwrap();
        let payload = b"Exif\0\0MM\0*GPSLatitude 10.7769 GPSLongitude 106.7009";
        let length = u16::try_from(payload.len() + 2).unwrap().to_be_bytes();
        let mut tagged = jpeg[..2].to_vec();
        tagged.extend_from_slice(&[0xFF, 0xE1, length[0], length[1]]);
        tagged.extend_from_slice(payload);
        tagged.extend_from_slice(&jpeg[2..]);
        assert!(image::load_from_memory(&tagged).is_ok());
        let processed = process(&tagged).unwrap();
        for variant in [&processed.display, &processed.thumbnail] {
            let found = |needle: &[u8]| variant.windows(needle.len()).any(|w| w == needle);
            assert!(!found(b"Exif") && !found(b"GPS"));
        }
    }

    #[test]
    fn decompression_bombs_are_rejected_from_the_header() {
        // 8000 × 8000 = 64 megapixels in a tiny, highly compressible PNG.
        let image = RgbImage::new(8000, 8000);
        let mut buffer = Vec::new();
        PngEncoder::new(&mut buffer)
            .write_image(image.as_raw(), 8000, 8000, image::ExtendedColorType::Rgb8)
            .unwrap();
        assert!(buffer.len() < MAX_UPLOAD_BYTES);
        assert!(matches!(
            process(&buffer),
            Err(ApplicationError::InvalidInput)
        ));
    }

    #[test]
    fn only_catalog_rendition_keys_name_an_image() {
        let (product, image) = (Uuid::now_v7(), Uuid::now_v7());
        let keys = ImageKeys::new(product, image);
        assert_eq!(image_of(&keys.display), Some(image));
        assert_eq!(image_of(&keys.thumbnail), Some(image));
        assert_eq!(
            image_of(&format!("{KEY_PREFIX}/{product}/{image}/original.png")),
            None
        );
        assert_eq!(
            image_of(&format!("{KEY_PREFIX}/{product}/not-an-id/display.jpg")),
            None
        );
        assert_eq!(image_of("other/display.jpg"), None);
    }

    #[test]
    fn small_images_are_not_upscaled() {
        let processed = process(&png(400, 300)).unwrap();
        assert_eq!((processed.width, processed.height), (400, 300));
    }

    #[test]
    fn non_images_tiny_images_and_oversized_uploads_are_rejected() {
        assert!(process(b"").is_err());
        assert!(process(b"<svg xmlns='http://www.w3.org/2000/svg'/>").is_err());
        assert!(process(b"GIF89a\x01\x00\x01\x00").is_err());
        assert!(process(&png(150, 900)).is_err());
        assert!(process(&vec![0xFF; MAX_UPLOAD_BYTES + 1]).is_err());
        let mut truncated = png(400, 400);
        truncated.truncate(64);
        assert!(process(&truncated).is_err());
    }
}

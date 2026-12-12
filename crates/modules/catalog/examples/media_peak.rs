//! Measures peak heap use and time of photograph processing.
//!
//! `cargo run --release -p vietstar-catalog --example media_peak [file...]`
//!
//! With no arguments it measures synthetic images at the size limits. Memory
//! depends on dimensions, not content, so synthetic sources are adequate for
//! the peak; output sizes from them say nothing about real photographs.

use image::{ImageEncoder, Rgb, RgbImage, Rgba, RgbaImage, codecs::png::PngEncoder};
use std::{
    alloc::{GlobalAlloc, Layout, System},
    sync::atomic::{AtomicUsize, Ordering},
    time::Instant,
};

struct Counting;
static CURRENT: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let pointer = unsafe { System.alloc(layout) };
        if !pointer.is_null() {
            let now = CURRENT.fetch_add(layout.size(), Ordering::Relaxed) + layout.size();
            PEAK.fetch_max(now, Ordering::Relaxed);
        }
        pointer
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        unsafe { System.dealloc(pointer, layout) };
        CURRENT.fetch_sub(layout.size(), Ordering::Relaxed);
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn png_rgb(width: u32, height: u32) -> Vec<u8> {
    let image = RgbImage::from_fn(width, height, |x, y| {
        Rgb([(x / 32 % 251) as u8, (y / 32 % 241) as u8, 120])
    });
    let mut buffer = Vec::new();
    PngEncoder::new(&mut buffer)
        .write_image(
            image.as_raw(),
            width,
            height,
            image::ExtendedColorType::Rgb8,
        )
        .unwrap();
    buffer
}

fn png_rgba(width: u32, height: u32) -> Vec<u8> {
    let image = RgbaImage::from_fn(width, height, |x, y| {
        Rgba([(x % 251) as u8, (y % 241) as u8, 90, (x % 200) as u8])
    });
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

fn measure(label: &str, source: &[u8]) {
    let base = CURRENT.load(Ordering::Relaxed);
    PEAK.store(base, Ordering::Relaxed);
    let started = Instant::now();
    let result = vietstar_catalog::media::process(source);
    let elapsed = started.elapsed();
    let peak = PEAK.load(Ordering::Relaxed) - base;
    match result {
        Ok(image) => println!(
            "{label}: source {} KiB, peak {} MiB, {} ms, display {}x{} {} KiB, thumbnail {} KiB",
            source.len() / 1024,
            peak / (1024 * 1024),
            elapsed.as_millis(),
            image.width,
            image.height,
            image.display.len() / 1024,
            image.thumbnail.len() / 1024,
        ),
        Err(error) => println!("{label}: rejected ({error})"),
    }
}

fn main() {
    let files: Vec<String> = std::env::args().skip(1).collect();
    if files.is_empty() {
        measure("synthetic RGB 8000x6000 (48 MP)", &png_rgb(8000, 6000));
        measure("synthetic RGBA 8000x6000 (48 MP)", &png_rgba(8000, 6000));
        measure("synthetic RGB 4000x3000 (12 MP)", &png_rgb(4000, 3000));
    }
    for file in files {
        measure(&file, &std::fs::read(&file).unwrap());
    }
}

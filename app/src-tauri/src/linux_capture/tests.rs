use super::*;

fn rgbx(px: &[[u8; 3]]) -> Vec<u8> {
    px.iter().flat_map(|p| [p[0], p[1], p[2], 0]).collect()
}

#[test]
fn padded_rows_are_packed_and_invalid_sizes_rejected() {
    let rows = vec![
        1, 2, 3, 0, 4, 5, 6, 0, 99, 99, 99, 99, 7, 8, 9, 0, 10, 11, 12, 0,
    ];
    assert_eq!(
        pack_rgbx(&rows, 2, 2, 12).unwrap(),
        vec![1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0, 10, 11, 12, 0]
    );
    assert!(pack_rgbx(&rows[..19], 2, 2, 12).is_none());
    assert!(pack_rgbx(&rows, 2, 2, 4).is_none());
    assert!(pack_rgbx(&rows, usize::MAX, 2, 12).is_none());
    assert!(pack_rgbx(&rows, 2, 0, 12).is_none());
}

#[test]
fn first_frame_wait_handles_frame_cancel_and_disconnect_without_capture() {
    gst::init().unwrap();
    let pipeline = gst::Pipeline::new();
    let (tx, rx) = mpsc::sync_channel(1);
    let cancel = CancellationToken::new();
    tx.send(RawFrame {
        width: 1,
        height: 1,
        data: vec![1, 2, 3, 0],
    })
    .unwrap();
    assert_eq!(
        wait_first_frame(&pipeline, &rx, &cancel).unwrap().data,
        vec![1, 2, 3, 0]
    );
    cancel.cancel();
    assert_eq!(
        wait_first_frame(&pipeline, &rx, &cancel)
            .err()
            .unwrap()
            .code,
        "cancelled"
    );
    drop(tx);
    assert_eq!(
        wait_first_frame(&pipeline, &rx, &CancellationToken::new())
            .err()
            .unwrap()
            .code,
        "failed"
    );
}

#[test]
fn scale_patch_is_relative_to_original_edge_not_compounded() {
    let base = Settings {
        max_edge: 400,
        ..Settings::default()
    };
    let patch = ScreenOptions {
        scale: Some(0.5),
        ..Default::default()
    };
    let once = patch.apply(base).unwrap();
    let twice = patch.apply(once).unwrap();
    assert_eq!(once, twice);
    assert_eq!(twice.max_edge, 400);
    let data = vec![100; 400 * 200 * 4];
    let encoded = prepare_frame(&data, 400, 200, &twice, None)
        .unwrap()
        .unwrap();
    assert_eq!((encoded.width, encoded.height), (200, 100));
}

#[test]
fn options_are_clamped_and_defaulted() {
    let base = Settings::default();
    let s = ScreenOptions::default().apply(base).unwrap();
    assert_eq!(s, base);

    let s = ScreenOptions {
        max_edge: Some(10_000.0),
        fps: Some(0.0),
        quality: Some(7.0),
        diff_threshold: Some(-3.0),
        keepalive_ms: Some(1.0),
        ..Default::default()
    }
    .apply(base)
    .unwrap();
    assert_eq!(s.max_edge, 3840);
    assert_eq!(s.fps, 1.0);
    assert_eq!(s.quality, 1.0);
    assert_eq!(s.diff_threshold, 0.0);
    assert_eq!(s.keepalive_ms, 500);

    let s = ScreenOptions {
        max_edge: Some(1.0),
        fps: Some(999.0),
        quality: Some(0.0),
        ..Default::default()
    }
    .apply(base)
    .unwrap();
    assert_eq!((s.max_edge, s.fps, s.quality), (160, 30.0, 0.1));
}

#[test]
fn pause_stays_until_it_is_lifted() {
    let parse = |json: &str| serde_json::from_str::<ScreenOptions>(json).unwrap();
    let paused = parse(r#"{"paused":true}"#)
        .apply(Settings::default())
        .unwrap();
    assert!(paused.paused);
    assert!(parse(r#"{"quality":0.5}"#).apply(paused).unwrap().paused);
    assert_eq!(
        parse(r#"{"paused":false}"#).apply(paused).unwrap(),
        Settings::default()
    );
}

#[test]
fn options_reject_unknown_format_and_codec() {
    let parse = |json: &str| serde_json::from_str::<ScreenOptions>(json).unwrap();
    for json in [r#"{"format":"webp"}"#, r#"{"videoCodec":"av1"}"#] {
        let e = parse(json).apply(Settings::default()).unwrap_err();
        assert_eq!(e.code, "invalid");
    }
    // A color setting saved by an older version is ignored
    let s = parse(r#"{"format":"jpeg","color":"c256"}"#)
        .apply(Settings::default())
        .unwrap();
    assert_eq!(s, Settings::default());
}

#[test]
fn video_options_keep_the_bitrate_and_count_key_frame_requests() {
    let parse = |json: &str| serde_json::from_str::<ScreenOptions>(json).unwrap();
    let s = parse(r#"{"videoCodec":"vp9","bitrate":800000,"images":false}"#)
        .apply(Settings::default())
        .unwrap();
    assert_eq!(
        s.video,
        Some(VideoParams {
            codec: Codec::Vp9,
            bitrate: 800_000
        })
    );
    assert!(!s.images);
    let held = parse(r#"{"hold":true,"keyframe":true}"#).apply(s).unwrap();
    assert_eq!((held.video, held.hold, held.keyframes), (s.video, true, 1));
    let again = parse(r#"{"keyframe":true}"#).apply(held).unwrap();
    assert_eq!(again.keyframes, 2);
    let off = parse(r#"{"videoCodec":"none"}"#).apply(again).unwrap();
    assert_eq!(off.video, None);
}

#[test]
fn video_size_is_even_and_follows_the_long_edge() {
    let s = Settings::default();
    assert_eq!(video_size(1920, 1080, &s), (1280, 720));
    assert_eq!(video_size(1367, 769, &s), (1280, 720));
    assert_eq!(video_size(801, 601, &s), (800, 600));
}

#[test]
fn video_follows_changes_requests_and_holds() {
    let params = VideoParams {
        codec: Codec::Vp9,
        bitrate: 500_000,
    };
    let s = Settings {
        video: Some(params),
        ..Settings::default()
    };
    let picture = |v: u8| RawFrame {
        width: 64,
        height: 48,
        data: (0..64 * 48 * 4)
            .map(|i| if i % 64 < 32 { v } else { 255 - v })
            .collect(),
    };
    let t = Instant::now();
    let at = |ms: u64| t + Duration::from_millis(ms);
    let raw = picture(10);
    let mut video = VideoState {
        dirty: true,
        ..Default::default()
    };
    let (packet, w, h) = video.encode(&raw, &s, at(0)).unwrap().unwrap();
    assert!(packet.key);
    assert_eq!((w, h), (64, 48));
    // Two more frames sharpen the still picture, then nothing
    assert!(video.encode(&raw, &s, at(10)).unwrap().is_none());
    assert!(video.encode(&raw, &s, at(200)).unwrap().is_some());
    assert!(video.encode(&raw, &s, at(400)).unwrap().is_some());
    assert!(video.encode(&raw, &s, at(600)).unwrap().is_none());
    // A key frame request encodes the still picture again
    let asked = Settings { keyframes: 1, ..s };
    let (packet, ..) = video.encode(&raw, &asked, at(800)).unwrap().unwrap();
    assert!(packet.key);
    // While held nothing is made. The change is sent once released
    let changed = picture(120);
    video.dirty = true;
    let held = Settings {
        hold: true,
        ..asked
    };
    assert!(video.encode(&changed, &held, at(1000)).unwrap().is_none());
    let (packet, ..) = video.encode(&changed, &asked, at(1200)).unwrap().unwrap();
    assert!(!packet.key);
    // Images only
    let none = Settings {
        video: None,
        ..asked
    };
    assert!(video.encode(&changed, &none, at(1400)).unwrap().is_none());
    assert!(video.encoder.is_none());
}

#[test]
fn a_window_being_resized_gives_one_new_size_a_second() {
    let s = Settings {
        video: Some(VideoParams {
            codec: Codec::Vp9,
            bitrate: 500_000,
        }),
        ..Settings::default()
    };
    let picture = |width: usize| RawFrame {
        width,
        height: 48,
        data: (0..width * 48 * 4).map(|i| (i % 251) as u8).collect(),
    };
    let t = Instant::now();
    let at = |ms: u64| t + Duration::from_millis(ms);
    let mut video = VideoState {
        dirty: true,
        ..Default::default()
    };
    assert!(video.encode(&picture(64), &s, at(0)).unwrap().is_some());
    // A new size right after waits, and the worker is woken when it may go out
    video.dirty = true;
    assert!(video.encode(&picture(80), &s, at(300)).unwrap().is_none());
    assert_eq!(video.wait(&s, at(300)), Some(Duration::from_millis(700)));
    let (packet, width, _) = video.encode(&picture(96), &s, at(1000)).unwrap().unwrap();
    assert!(packet.key);
    assert_eq!(width, 96);
    // Back to the size of the encoder while waiting: nothing is waited for any more
    video.dirty = true;
    assert!(video.encode(&picture(80), &s, at(1100)).unwrap().is_none());
    video.dirty = true;
    video.encode(&picture(96), &s, at(1200)).unwrap();
    assert!(!video.resizing);
}

/// CPU seconds this process has used, the encoder threads included
fn cpu_seconds() -> f64 {
    let stat = std::fs::read_to_string("/proc/self/stat").unwrap();
    let fields: Vec<&str> = stat.rsplit_once(") ").unwrap().1.split(' ').collect();
    (fields[11].parse::<u64>().unwrap() + fields[12].parse::<u64>().unwrap()) as f64 / 100.0
}

/// A synthetic 1920x1080 screen: text scrolling in a window, or moving colored blocks on a gradient
fn scene(moving: bool, t: f64) -> RawFrame {
    let (w, h) = (1920usize, 1080usize);
    let mut data = vec![255u8; w * h * 4];
    let scroll = (t * 120.0) as usize;
    for y in 0..h {
        for x in 0..w {
            let p = if moving {
                let (dx, dy) = (x + (t * 90.0) as usize, y + (t * 50.0) as usize);
                if (dx / 90 + dy / 70) % 5 == 0 {
                    [(dx % 256) as u8, (dy % 256) as u8, 120]
                } else {
                    [(x * 200 / w) as u8, 90, (y * 200 / h) as u8]
                }
            } else {
                let line = y + scroll;
                let (row, col) = (line / 24, x / 9);
                let seed = (row.wrapping_mul(2654435761) ^ col.wrapping_mul(40503)) >> 3;
                let ink = line % 24 < 14
                    && seed % 7 != 0
                    && col < 40 + row * 37 % 150
                    && (seed >> (x % 9 / 2 + (line % 14) / 3 * 2)) & 1 == 1;
                if ink {
                    [31, 35, 40]
                } else {
                    [255, 255, 255]
                }
            };
            data[(y * w + x) * 4..][..3].copy_from_slice(&p);
        }
    }
    RawFrame {
        width: w,
        height: h,
        data,
    }
}

/// Prints the CPU, the time and the size per frame of images and of video:
/// `cargo test --release measure_screen -- --ignored --nocapture`
#[test]
#[ignore = "a measurement, not a check"]
fn measure_screen_encoding() {
    gst::init().unwrap();
    const FRAMES: u32 = 40;
    for (max_edge, fps, quality, bitrate) in
        [(1280, 5.0, 0.6, 1_500_000), (1920, 20.0, 0.8, 3_000_000)]
    {
        for moving in [false, true] {
            let frames: Vec<RawFrame> = (0..FRAMES)
                .map(|i| scene(moving, f64::from(i) / fps))
                .collect();
            for codec in [None, Some(Codec::Vp9), Some(Codec::Vp8)] {
                let s = Settings {
                    max_edge,
                    fps,
                    quality,
                    video: codec.map(|codec| VideoParams { codec, bitrate }),
                    ..Settings::default()
                };
                let mut video = VideoState::default();
                let start = Instant::now();
                let (cpu, wall) = (cpu_seconds(), Instant::now());
                let mut bytes = 0;
                for (i, raw) in frames.iter().enumerate() {
                    if codec.is_none() {
                        let made = prepare_frame(&raw.data, raw.width, raw.height, &s, None);
                        bytes += made.unwrap().unwrap().jpeg.len();
                    } else {
                        video.dirty = true;
                        let at = start + Duration::from_secs_f64(i as f64 / fps);
                        let made = video.encode(raw, &s, at).unwrap();
                        bytes += made.map_or(0, |(packet, ..)| packet.data.len());
                    }
                }
                println!(
                    "MEASURE {max_edge} {fps}fps {} {}: cpu {:.1} ms/frame, time {:.1} ms/frame, {} bytes/frame",
                    if moving { "moving" } else { "scroll" },
                    codec.map_or("jpeg", Codec::name),
                    (cpu_seconds() - cpu) * 1000.0 / f64::from(FRAMES),
                    wall.elapsed().as_secs_f64() * 1000.0 / f64::from(FRAMES),
                    bytes / FRAMES as usize,
                );
            }
        }
    }
}

#[test]
fn fit_keeps_aspect_and_never_upscales() {
    assert_eq!(fit_size(3840, 2160, 1280), (1280, 720));
    assert_eq!(fit_size(720, 1280, 640), (360, 640));
    assert_eq!(fit_size(800, 600, 1280), (800, 600));
    assert_eq!(fit_size(1, 100_000, 160), (1, 160));
}

#[test]
fn downscale_averages_blocks() {
    // 2×2 → 1×1 の平均
    let src = rgbx(&[[0, 0, 0], [100, 0, 0], [0, 200, 0], [100, 200, 255]]);
    assert_eq!(downscale_rgb(&src, 2, 2, 1, 1), vec![50, 100, 64]);
    // 同じ大きさなら画素はそのまま
    let same = downscale_rgb(&src, 2, 2, 2, 2);
    assert_eq!(same, vec![0, 0, 0, 100, 0, 0, 0, 200, 0, 100, 200, 255]);
}

#[test]
fn span_covers_every_source_pixel_once() {
    for (sw, dw) in [(1920usize, 64usize), (7, 3), (3, 7), (5, 5)] {
        let mut next = 0;
        for i in 0..dw {
            let (a, b) = span(i, dw, sw);
            assert!(b > a && b <= sw);
            if sw >= dw {
                assert_eq!(a, next, "gap at {i}");
                next = b;
            }
        }
        if sw >= dw {
            assert_eq!(next, sw);
        }
    }
}

#[test]
fn change_detection_uses_mean_and_peak() {
    let a = vec![10u8; 30];
    assert!(!changed(&a, &a, 0.0));
    // 全体に 1 ずつの差: 平均 1 は 1.5 以下
    let b: Vec<u8> = a.iter().map(|v| v + 1).collect();
    assert!(!changed(&a, &b, 1.5));
    assert!(changed(&a, &b, 0.5));
    // 1 画素だけ大きく変わった（平均は小さい）
    let mut c = a.clone();
    c[0..3].copy_from_slice(&[200, 200, 200]);
    assert!(changed(&a, &c, 100.0));
    // 形が違うものは変わったとみなす
    assert!(changed(&a, &a[..3], 1.5));
}

#[test]
fn pacer_averages_to_the_requested_rate() {
    // 30 fps の源を 1 秒流したとき、25 fps の設定では約 25 枚、5 fps では 5 枚になる
    for (fps, expect) in [(25.0f64, 25i32), (5.0, 5), (30.0, 30), (7.0, 7)] {
        let t0 = Instant::now();
        let interval = Duration::from_secs_f64(1.0 / fps);
        let mut next = None;
        let n = (0..=30)
            .filter(|i| take_slot(&mut next, t0 + Duration::from_micros(33_333 * i), interval))
            .count() as i32;
        assert!((n - expect).abs() <= 1, "fps {fps}: {n}");
    }
}

#[test]
fn jpeg_quality_range() {
    assert_eq!(jpeg_quality(0.6), 60);
    assert_eq!(jpeg_quality(0.0), 1);
    assert_eq!(jpeg_quality(1.0), 100);
}

#[test]
fn prepare_frame_encodes_then_skips_unchanged() {
    let s = Settings {
        max_edge: 160,
        ..Settings::default()
    };
    let frame: Vec<u8> = (0..8 * 4 * 4).map(|i| (i % 251) as u8).collect();
    let first = prepare_frame(&frame, 8, 4, &s, None)
        .unwrap()
        .expect("最初は必ず送る");
    assert_eq!((first.width, first.height), (8, 4));
    assert_eq!(&first.jpeg[..2], &[0xFF, 0xD8], "JPEG の SOI");
    assert!(prepare_frame(&frame, 8, 4, &s, Some(&first.thumb))
        .unwrap()
        .is_none());
    assert!(prepare_frame(&frame[..10], 8, 4, &s, None).is_err());
}

#[test]
fn errors_serialize_as_code_and_message() {
    let v = serde_json::to_value(CaptureError::cancelled()).unwrap();
    assert_eq!(v["code"], "cancelled");
    assert!(v["message"].as_str().unwrap().contains("キャンセル"));
}

#[test]
fn portal_errors_map_to_codes() {
    assert_eq!(
        portal_error(ashpd::Error::Response(ResponseError::Cancelled)).code,
        "cancelled"
    );
    assert_eq!(
        portal_error(ashpd::Error::Response(ResponseError::Other)).code,
        "failed"
    );
    assert_eq!(
        portal_error(ashpd::Error::RequiresVersion(4, 3)).code,
        "unavailable"
    );
}

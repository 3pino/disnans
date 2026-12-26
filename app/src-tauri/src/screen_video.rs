//! VP9 / VP8 encoding of the Linux screen capture with GStreamer: appsrc → videoconvert → vp9enc (vp8enc) → appsink.
//! One frame goes in and one comes out (no lag). `vp9enc` and `vp8enc` come from gstreamer1.0-plugins-good.

use std::time::Instant;

use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;
use gstreamer_video as gst_video;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Codec {
    Vp9,
    Vp8,
}

impl Codec {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "vp9" => Some(Self::Vp9),
            "vp8" => Some(Self::Vp8),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Vp9 => "vp9",
            Self::Vp8 => "vp8",
        }
    }

    /// The color matrix the encoder is fed with, by the name WebCodecs uses. It follows the size as players guess
    /// it for a stream that does not say: BT.709 for high definition, BT.601 below
    pub fn matrix(height: u32) -> &'static str {
        if height > 576 {
            "bt709"
        } else {
            "smpte170m"
        }
    }

    fn element(self) -> &'static str {
        match self {
            Self::Vp9 => "vp9enc",
            Self::Vp8 => "vp8enc",
        }
    }
}

/// What the encoder is built for. A change builds a new one, which starts with a key frame
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EncoderConfig {
    pub codec: Codec,
    pub width: u32,
    pub height: u32,
    /// bits per second
    pub bitrate: u32,
    /// Encoder speed (`cpu-used`): higher uses less CPU
    pub speed: i32,
}

/// One encoded frame
pub struct Packet {
    pub data: Vec<u8>,
    pub key: bool,
}

/// VP9 / VP8 need no more than this to give out a frame
const PULL_TIMEOUT: u64 = 3;

pub struct Encoder {
    pipeline: gst::Pipeline,
    src: gst_app::AppSrc,
    sink: gst_app::AppSink,
    config: EncoderConfig,
    started: Instant,
}

impl Encoder {
    pub fn new(config: EncoderConfig) -> Result<Self, String> {
        gst::init().map_err(|e| format!("GStreamer: {e}"))?;
        let EncoderConfig {
            codec,
            width,
            height,
            bitrate,
            speed,
        } = config;
        let caps = gst::Caps::builder("video/x-raw")
            .field("format", "RGB")
            .field("width", width as i32)
            .field("height", height as i32)
            .field("framerate", gst::Fraction::new(0, 1))
            .build();
        let src = gst_app::AppSrc::builder()
            .caps(&caps)
            .format(gst::Format::Time)
            .is_live(true)
            .build();
        let element = |name: &str| {
            gst::ElementFactory::make(name)
                .build()
                .map_err(|e| format!("{name}: {e}"))
        };
        let convert = element("videoconvert")?;
        let filter = element("capsfilter")?;
        let colorimetry = if Codec::matrix(height) == "bt709" {
            "bt709"
        } else {
            "bt601"
        };
        filter.set_property(
            "caps",
            gst::Caps::builder("video/x-raw")
                .field("format", "I420")
                .field("colorimetry", colorimetry)
                .build(),
        );
        if gst::ElementFactory::find(codec.element()).is_none() {
            return Err(format!("{} is missing", codec.element()));
        }
        let speed = speed.to_string();
        let bitrate = bitrate.to_string();
        let mut builder = gst::ElementFactory::make(codec.element())
            // Real time: one frame in, one frame out
            .property_from_str("deadline", "1")
            .property_from_str("lag-in-frames", "0")
            .property_from_str("cpu-used", &speed)
            .property_from_str("end-usage", "vbr")
            .property_from_str("target-bitrate", &bitrate)
            .property_from_str("min-quantizer", "4")
            .property_from_str("max-quantizer", "52")
            // Key frames only when asked for. Limit their size so they do not hold up the call audio
            .property_from_str("keyframe-max-dist", "2147483647")
            .property_from_str("max-intra-bitrate", "400")
            // Two are enough for 1080p at 20 fps. With four on a four-core machine the threads busy-wait for each other
            .property_from_str("threads", "2");
        if codec == Codec::Vp9 {
            builder = builder.property_from_str("row-mt", "true");
        }
        let encoder = builder
            .build()
            .map_err(|e| format!("{}: {e}", codec.element()))?;
        let sink = gst_app::AppSink::builder().sync(false).build();
        let pipeline = gst::Pipeline::new();
        let chain = [
            src.upcast_ref::<gst::Element>(),
            &convert,
            &filter,
            &encoder,
            sink.upcast_ref::<gst::Element>(),
        ];
        pipeline
            .add_many(chain)
            .map_err(|e| format!("encoder pipeline: {e}"))?;
        gst::Element::link_many(chain).map_err(|e| format!("encoder link: {e}"))?;
        if pipeline.set_state(gst::State::Playing).is_err() {
            let _ = pipeline.set_state(gst::State::Null);
            return Err("encoder did not start".into());
        }
        Ok(Self {
            pipeline,
            src,
            sink,
            config,
            started: Instant::now(),
        })
    }

    pub fn config(&self) -> EncoderConfig {
        self.config
    }

    /// Encodes one frame of packed RGB (`width * height * 3` bytes)
    pub fn encode(&mut self, rgb: &[u8], force_key: bool) -> Result<Packet, String> {
        let (w, h) = (self.config.width as usize, self.config.height as usize);
        if rgb.len() != w * h * 3 {
            return Err("frame size does not match the encoder".into());
        }
        if force_key {
            let event = gst_video::UpstreamForceKeyUnitEvent::builder()
                .all_headers(true)
                .build();
            self.sink.send_event(event);
        }
        let mut buffer = gst::Buffer::from_mut_slice(padded_rows(rgb, w, h));
        let pts = gst::ClockTime::from_nseconds(self.started.elapsed().as_nanos() as u64);
        buffer.get_mut().ok_or("buffer is shared")?.set_pts(pts);
        self.src
            .push_buffer(buffer)
            .map_err(|e| format!("encoder input: {e:?}"))?;
        let sample = self
            .sink
            .try_pull_sample(gst::ClockTime::from_seconds(PULL_TIMEOUT))
            .ok_or("the encoder gave no output")?;
        let buffer = sample.buffer().ok_or("the encoder gave an empty sample")?;
        let key = !buffer.flags().contains(gst::BufferFlags::DELTA_UNIT);
        let data = buffer
            .map_readable()
            .map_err(|e| format!("encoder output: {e}"))?
            .to_vec();
        Ok(Packet { data, key })
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

/// GStreamer expects every RGB row to start on a 4-byte boundary
fn padded_rows(rgb: &[u8], w: usize, h: usize) -> Vec<u8> {
    let row = w * 3;
    let stride = row.div_ceil(4) * 4;
    if stride == row {
        return rgb.to_vec();
    }
    let mut out = vec![0u8; stride * h];
    for (to, from) in out.chunks_exact_mut(stride).zip(rgb.chunks_exact(row)) {
        to[..row].copy_from_slice(from);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture(w: u32, h: u32, shift: u32) -> Vec<u8> {
        let mut out = Vec::with_capacity((w * h * 3) as usize);
        for y in 0..h {
            for x in 0..w {
                let v = (((x + shift) / 8 + y / 8) % 2 * 200) as u8;
                out.extend_from_slice(&[v, v / 2, 255 - v]);
            }
        }
        out
    }

    #[test]
    fn rows_are_padded_to_four_bytes() {
        // 2 pixels are 6 bytes: two bytes of padding after each row
        let rgb: Vec<u8> = (1..=12).collect();
        assert_eq!(
            padded_rows(&rgb, 2, 2),
            vec![1, 2, 3, 4, 5, 6, 0, 0, 7, 8, 9, 10, 11, 12, 0, 0]
        );
        assert_eq!(padded_rows(&rgb, 4, 1), rgb);
    }

    #[test]
    fn frames_come_out_one_for_one_and_a_key_frame_on_request() {
        for codec in [Codec::Vp9, Codec::Vp8] {
            // 322 pixels a row is not a multiple of 4 bytes
            let config = EncoderConfig {
                codec,
                width: 322,
                height: 180,
                bitrate: 500_000,
                speed: 7,
            };
            let mut encoder = Encoder::new(config).unwrap();
            let first = encoder.encode(&picture(322, 180, 0), false).unwrap();
            assert!(first.key, "{codec:?}: the first frame is a key frame");
            let second = encoder.encode(&picture(322, 180, 0), false).unwrap();
            assert!(!second.key);
            assert!(second.data.len() < first.data.len());
            let third = encoder.encode(&picture(322, 180, 3), true).unwrap();
            assert!(third.key, "{codec:?}: asked for a key frame");
            let fourth = encoder.encode(&picture(322, 180, 6), false).unwrap();
            assert!(!fourth.key);
        }
    }

    #[test]
    fn a_wrong_sized_frame_is_refused() {
        let config = EncoderConfig {
            codec: Codec::Vp9,
            width: 64,
            height: 64,
            bitrate: 100_000,
            speed: 8,
        };
        let mut encoder = Encoder::new(config).unwrap();
        assert!(encoder.encode(&[0; 12], false).is_err());
    }
}

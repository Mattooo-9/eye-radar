#![no_std]

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo) -> ! {
    loop {}
}

const METERS_PER_DEG_LAT: f64 = 111_139.0;

#[inline(always)]
fn floor_f64(x: f64) -> f64 {
    #[cfg(target_arch = "wasm32")]
    {
        // IEEE-754 compliant floor without std dependency
        let i = x as i64;
        let fi = i as f64;
        if x < fi { fi - 1.0 } else { fi }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let i = x as i64;
        let fi = i as f64;
        if x < fi { fi - 1.0 } else { fi }
    }
}

/// Squared local equirectangular distance in m^2 for zero-allocation correlation gating.
#[no_mangle]
pub extern "C" fn fast_flat_dist_sq_m(
    lat1: f64,
    lon1: f64,
    lat2: f64,
    lon2: f64,
    cos_lat: f64,
) -> f64 {
    let d_lat = (lat2 - lat1) * METERS_PER_DEG_LAT;
    let d_lon = (lon2 - lon1) * METERS_PER_DEG_LAT * cos_lat;
    d_lat * d_lat + d_lon * d_lon
}

/// Shortest signed angular delta in [-180, 180) degrees.
#[no_mangle]
pub extern "C" fn shortest_angle_delta_deg(from_deg: f64, to_deg: f64) -> f64 {
    let diff = to_deg - from_deg + 180.0;
    let wrapped = diff - 360.0 * floor_f64(diff / 360.0);
    wrapped - 180.0
}

/// Smooth circular interpolation wrapped cleanly into [0, 360) degrees.
#[no_mangle]
pub extern "C" fn lerp_angle_deg(from_deg: f64, to_deg: f64, alpha: f64) -> f64 {
    let raw = from_deg + shortest_angle_delta_deg(from_deg, to_deg) * alpha;
    raw - 360.0 * floor_f64(raw / 360.0)
}

use core::ptr::addr_of_mut;

const EARTH_RADIUS_M: f64 = 6_371_000.0;
const METERS_PER_DEG_LAT: f64 = 111_139.0;
const SCRATCH_LEN: usize = 1024;

#[repr(C, align(8))]
struct ScratchSlab {
    data: [f64; SCRATCH_LEN],
}

static mut SCRATCH: ScratchSlab = ScratchSlab {
    data: [0.0; SCRATCH_LEN],
};

#[inline(always)]
unsafe fn scratch_ptr() -> *mut f64 {
    (*addr_of_mut!(SCRATCH)).data.as_mut_ptr()
}

#[inline(always)]
unsafe fn read_s(idx: usize) -> f64 {
    *scratch_ptr().add(idx)
}

#[inline(always)]
unsafe fn write_s(idx: usize, val: f64) {
    *scratch_ptr().add(idx) = val;
}

/// Exposes the aligned f64 scratch slab base pointer to JS/TS callers.
#[no_mangle]
pub extern "C" fn wasm_scratch_ptr() -> *mut f64 {
    unsafe { scratch_ptr() }
}

/// Exact spherical Earth Haversine distance in meters (R = 6,371,000 m).
#[no_mangle]
pub extern "C" fn haversine_meters(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let d_lat = (lat2 - lat1).to_radians();
    let d_lon = (lon2 - lon1).to_radians();
    let lat1_rad = lat1.to_radians();
    let lat2_rad = lat2.to_radians();

    let sin_dlat = (d_lat * 0.5).sin();
    let sin_dlon = (d_lon * 0.5).sin();
    let a = (sin_dlat * sin_dlat + lat1_rad.cos() * lat2_rad.cos() * sin_dlon * sin_dlon)
        .clamp(0.0, 1.0);

    2.0 * EARTH_RADIUS_M * a.sqrt().asin()
}

/// Geodesic forward azimuth in [0, 360) degrees.
#[no_mangle]
pub extern "C" fn bearing_degrees(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let lat1_rad = lat1.to_radians();
    let lat2_rad = lat2.to_radians();
    let d_lon = (lon2 - lon1).to_radians();

    let y = d_lon.sin() * lat2_rad.cos();
    let x = lat1_rad.cos() * lat2_rad.sin() - lat1_rad.sin() * lat2_rad.cos() * d_lon.cos();
    let deg = y.atan2(x).to_degrees();
    let wrapped = deg.rem_euclid(360.0);
    if wrapped >= 360.0 { 0.0 } else { wrapped }
}

/// Spherical Earth destination point written into SCRATCH[0..2] = [next_lat, next_lon].
#[no_mangle]
pub extern "C" fn destination_point(lat: f64, lon: f64, heading_deg: f64, distance_meters: f64) {
    let ang_dist = distance_meters / EARTH_RADIUS_M;
    let head_rad = heading_deg.to_radians();
    let lat_rad = lat.to_radians();
    let lon_rad = lon.to_radians();

    let sin_lat = lat_rad.sin();
    let cos_lat = lat_rad.cos();
    let sin_d = ang_dist.sin();
    let cos_d = ang_dist.cos();

    let next_lat = (sin_lat * cos_d + cos_lat * sin_d * head_rad.cos())
        .clamp(-1.0, 1.0)
        .asin();
    let next_lon = lon_rad
        + (head_rad.sin() * sin_d * cos_lat).atan2(cos_d - sin_lat * next_lat.sin());

    unsafe {
        write_s(0, next_lat.to_degrees());
        write_s(1, next_lon.to_degrees());
    }
}

/// Zero-allocation squared flat-earth distance in m^2 for correlation pre-filtering.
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
    let wrapped = diff - 360.0 * (diff / 360.0).floor();
    wrapped - 180.0
}

/// Smooth circular interpolation wrapped cleanly into [0, 360) degrees.
#[no_mangle]
pub extern "C" fn lerp_angle_deg(from_deg: f64, to_deg: f64, alpha: f64) -> f64 {
    let raw = from_deg + shortest_angle_delta_deg(from_deg, to_deg) * alpha;
    let wrapped = raw.rem_euclid(360.0);
    if wrapped >= 360.0 { 0.0 } else { wrapped }
}

/// Ray-casting polygon containment test reading vertex pairs [lat_i, lon_i] from SCRATCH[0..2*vertex_count].
#[no_mangle]
pub extern "C" fn point_in_polygon(lat: f64, lon: f64, vertex_count: usize) -> i32 {
    if vertex_count < 3 || vertex_count * 2 > SCRATCH_LEN {
        return 0;
    }
    let mut inside = false;
    let mut j = vertex_count - 1;
    for i in 0..vertex_count {
        let (lat_i, lon_i, lat_j, lon_j) = unsafe {
            (
                read_s(i * 2),
                read_s(i * 2 + 1),
                read_s(j * 2),
                read_s(j * 2 + 1),
            )
        };
        if (lat_i > lat) != (lat_j > lat) {
            let denom = lat_j - lat_i;
            if denom.abs() > 1e-12 && lon < ((lon_j - lon_i) * (lat - lat_i)) / denom + lon_i {
                inside = !inside;
            }
        }
        j = i;
    }
    if inside { 1 } else { 0 }
}

#[inline(always)]
fn symmetrize4(p: &mut [[f64; 4]; 4]) {
    for i in 0..4 {
        for j in i..4 {
            let val = 0.5 * (p[i][j] + p[j][i]);
            p[i][j] = val;
            p[j][i] = val;
        }
        if p[i][i] < 1e-6 {
            p[i][i] = 1e-6;
        }
    }
}

#[inline(always)]
fn mat_mul4(a: &[[f64; 4]; 4], b: &[[f64; 4]; 4]) -> [[f64; 4]; 4] {
    let mut out = [[0.0; 4]; 4];
    for i in 0..4 {
        for k in 0..4 {
            let aik = a[i][k];
            if aik == 0.0 {
                continue;
            }
            for j in 0..4 {
                out[i][j] += aik * b[k][j];
            }
        }
    }
    out
}

#[inline(always)]
fn mat_mul4_tb(a: &[[f64; 4]; 4], b: &[[f64; 4]; 4]) -> [[f64; 4]; 4] {
    let mut out = [[0.0; 4]; 4];
    for i in 0..4 {
        for j in 0..4 {
            let mut sum = 0.0;
            for k in 0..4 {
                sum += a[i][k] * b[j][k];
            }
            out[i][j] = sum;
        }
    }
    out
}

/// Exact Bar-Shalom 4-state ENU Kalman predict+update step (CV when |omega*dt| < 1e-4, else CT).
/// Input:  SCRATCH[0..4] = x_mixed, SCRATCH[4..20] = row-major P_mixed.
/// Output: SCRATCH[20..24] = x_post, SCRATCH[24..40] = P_post, SCRATCH[40] = maha_sq, SCRATCH[41] = sqrt_det.
#[no_mangle]
pub extern "C" fn imm_predict_and_update(
    dt: f64,
    omega: f64,
    q_density: f64,
    zx: f64,
    zy: f64,
    r_axis_sq: f64,
) {
    let mut x = [0.0; 4];
    let mut p_mixed = [[0.0; 4]; 4];
    unsafe {
        for i in 0..4 {
            x[i] = read_s(i);
            for j in 0..4 {
                p_mixed[i][j] = read_s(4 + i * 4 + j);
            }
        }
    }

    let w_dt = omega * dt;
    let (x_pred, f_mat) = if w_dt.abs() < 1e-4 {
        (
            [x[0] + x[2] * dt, x[1] + x[3] * dt, x[2], x[3]],
            [
                [1.0, 0.0, dt, 0.0],
                [0.0, 1.0, 0.0, dt],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        )
    } else {
        let s = w_dt.sin();
        let c = w_dt.cos();
        let s_over_w = s / omega;
        let one_minus_c_over_w = (1.0 - c) / omega;
        let vx = x[2];
        let vy = x[3];
        (
            [
                x[0] + vx * s_over_w + vy * one_minus_c_over_w,
                x[1] - vx * one_minus_c_over_w + vy * s_over_w,
                vx * c + vy * s,
                -vx * s + vy * c,
            ],
            [
                [1.0, 0.0, s_over_w, one_minus_c_over_w],
                [0.0, 1.0, -one_minus_c_over_w, s_over_w],
                [0.0, 0.0, c, s],
                [0.0, 0.0, -s, c],
            ],
        )
    };

    let dt2 = dt * dt;
    let dt3 = dt2 * dt;
    let q_pos = (q_density * dt3) / 3.0;
    let q_cross = (q_density * dt2) / 2.0;
    let q_vel = q_density * dt;

    let fp = mat_mul4(&f_mat, &p_mixed);
    let mut p_pred = mat_mul4_tb(&fp, &f_mat);
    p_pred[0][0] += q_pos;
    p_pred[0][2] += q_cross;
    p_pred[1][1] += q_pos;
    p_pred[1][3] += q_cross;
    p_pred[2][0] += q_cross;
    p_pred[2][2] += q_vel;
    p_pred[3][1] += q_cross;
    p_pred[3][3] += q_vel;
    symmetrize4(&mut p_pred);

    let rx = zx - x_pred[0];
    let ry = zy - x_pred[1];
    let s00 = (p_pred[0][0] + r_axis_sq).max(1.0);
    let s01 = p_pred[0][1];
    let s11 = (p_pred[1][1] + r_axis_sq).max(1.0);
    let det = (s00 * s11 - s01 * s01).max(1e-6);
    let inv00 = s11 / det;
    let inv01 = -s01 / det;
    let inv11 = s00 / det;

    let maha_sq = (rx * rx * inv00 + 2.0 * rx * ry * inv01 + ry * ry * inv11).max(0.0);
    let sqrt_det = det.sqrt();

    let mut k_cols = [[0.0; 2]; 4];
    for i in 0..4 {
        k_cols[i][0] = p_pred[i][0] * inv00 + p_pred[i][1] * inv01;
        k_cols[i][1] = p_pred[i][0] * inv01 + p_pred[i][1] * inv11;
    }

    let x_post = [
        x_pred[0] + k_cols[0][0] * rx + k_cols[0][1] * ry,
        x_pred[1] + k_cols[1][0] * rx + k_cols[1][1] * ry,
        x_pred[2] + k_cols[2][0] * rx + k_cols[2][1] * ry,
        x_pred[3] + k_cols[3][0] * rx + k_cols[3][1] * ry,
    ];

    let i_minus_kh = [
        [1.0 - k_cols[0][0], -k_cols[0][1], 0.0, 0.0],
        [-k_cols[1][0], 1.0 - k_cols[1][1], 0.0, 0.0],
        [-k_cols[2][0], -k_cols[2][1], 1.0, 0.0],
        [-k_cols[3][0], -k_cols[3][1], 0.0, 1.0],
    ];
    let left_tmp = mat_mul4(&i_minus_kh, &p_pred);
    let mut p_post = mat_mul4_tb(&left_tmp, &i_minus_kh);
    for i in 0..4 {
        for j in 0..4 {
            p_post[i][j] +=
                r_axis_sq * (k_cols[i][0] * k_cols[j][0] + k_cols[i][1] * k_cols[j][1]);
        }
    }
    symmetrize4(&mut p_post);

    unsafe {
        for i in 0..4 {
            write_s(20 + i, x_post[i]);
            for j in 0..4 {
                write_s(24 + i * 4 + j, p_post[i][j]);
            }
        }
        write_s(40, maha_sq);
        write_s(41, sqrt_det);
    }
}

/// 60fps Canvas2D aerodynamic glide & nose-alignment step written into SCRATCH[48..51] = [lat, lon, heading].
#[no_mangle]
pub extern "C" fn aerodynamic_smooth_step(
    prev_lat: f64,
    prev_lon: f64,
    prev_heading: f64,
    target_lat: f64,
    target_lon: f64,
    target_heading: f64,
    speed_ms: f64,
    dt_sec: f64,
    lat_cos: f64,
    has_known_heading: i32,
) {
    let safe_cos = if lat_cos.abs() < 1e-4 { 1.0 } else { lat_cos };
    let turn_alpha = 1.0 - (-9.0 * dt_sec).exp();
    let cur_heading = lerp_angle_deg(prev_heading, target_heading, turn_alpha);

    let move_rad = cur_heading.to_radians();
    let move_dist_m = if has_known_heading != 0 {
        speed_ms * dt_sec
    } else {
        0.0
    };
    let forward_lat = prev_lat + (move_dist_m * move_rad.cos()) / METERS_PER_DEG_LAT;
    let forward_lon = prev_lon + (move_dist_m * move_rad.sin()) / (METERS_PER_DEG_LAT * safe_cos);

    let pos_alpha = 1.0 - (-2.8 * dt_sec).exp();
    let cur_lat = forward_lat + (target_lat - forward_lat) * pos_alpha;
    let cur_lon = forward_lon + (target_lon - forward_lon) * pos_alpha;

    unsafe {
        write_s(48, cur_lat);
        write_s(49, cur_lon);
        write_s(50, cur_heading);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    // Serialize access to the single-threaded WASM SCRATCH slab across parallel cargo test threads
    static SCRATCH_TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn test_geodesy_and_angles() {
        let _guard = SCRATCH_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let d = haversine_meters(50.4501, 30.5234, 46.4825, 30.7233);
        assert!(d > 441_000.0 && d < 442_500.0, "d={}", d);

        let b = bearing_degrees(50.45, 30.52, 50.45, 31.52);
        assert!((b - 89.6).abs() < 1.0, "b={}", b);

        destination_point(50.0, 30.0, 0.0, 111_195.0);
        unsafe {
            assert!((read_s(0) - 51.0).abs() < 0.02);
            assert!((read_s(1) - 30.0).abs() < 0.01);
        }

        assert!((shortest_angle_delta_deg(350.0, 10.0) - 20.0).abs() < 1e-9);
        assert!((shortest_angle_delta_deg(10.0, 350.0) + 20.0).abs() < 1e-9);
        assert!((lerp_angle_deg(350.0, 10.0, 0.5) - 0.0).abs() < 1e-9);
    }

    #[test]
    fn test_polygon_and_imm_step() {
        let _guard = SCRATCH_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let poly = [(49.0, 29.0), (51.0, 29.0), (51.0, 32.0), (49.0, 32.0)];
        unsafe {
            for (i, (la, lo)) in poly.iter().enumerate() {
                write_s(i * 2, *la);
                write_s(i * 2 + 1, *lo);
            }
        }
        assert_eq!(point_in_polygon(50.45, 30.52, poly.len()), 1);
        assert_eq!(point_in_polygon(55.75, 37.61, poly.len()), 0);

        // Run a CV step and confirm posterior & covariance invariants
        unsafe {
            write_s(0, 0.0);
            write_s(1, 0.0);
            write_s(2, 100.0);
            write_s(3, 50.0);
            for i in 0..4 {
                for j in 0..4 {
                    write_s(4 + i * 4 + j, if i == j { 2500.0 } else { 0.0 });
                }
            }
        }
        imm_predict_and_update(1.0, 0.0, 0.12, 102.0, 49.0, 2500.0);
        unsafe {
            let x_post0 = read_s(20);
            let p_post01 = read_s(24 + 1);
            let p_post10 = read_s(24 + 4);
            let maha = read_s(40);
            assert!(x_post0 > 99.0 && x_post0 < 103.0);
            assert!((p_post01 - p_post10).abs() < 1e-9);
            assert!(maha < 1.0);
        }
    }
}

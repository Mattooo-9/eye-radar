import { describe, expect, it } from "vitest";
import { KalmanFilter2D } from "../server/core/kalman.js";
import { ImmFilter2D } from "../server/core/immFilter.js";

describe("KalmanFilter2D", () => {
  it("initializes with measurement and zero velocity", () => {
    const kf = new KalmanFilter2D();
    const result = kf.update(1000, 50.45, 30.52);

    expect(result.lat).toBe(50.45);
    expect(result.lon).toBe(30.52);
    expect(result.velocityLat).toBe(0);
    expect(result.velocityLon).toBe(0);
    expect(result.uncertaintyRadiusMeters).toBeGreaterThan(100);
  });

  it("smooths noisy measurements and estimates velocity", () => {
    const kf = new KalmanFilter2D();

    // Constant northward movement: ~0.001 deg/sec
    kf.update(1000, 50.000, 30.000);
    kf.update(2000, 50.001, 30.000);
    const r3 = kf.update(3000, 50.0021, 30.0001);

    expect(r3.velocityLat).toBeGreaterThan(0.0005);
    expect(r3.lat).toBeCloseTo(50.002, 2);
  });

  it("predicts position forward when no measurements arrive", () => {
    const kf = new KalmanFilter2D();
    kf.update(1000, 50.0, 30.0);
    kf.update(2000, 50.01, 30.0);

    const predicted = kf.predict(4000);
    expect(predicted).not.toBeNull();
    if (predicted) {
      expect(predicted.lat).toBeGreaterThan(50.01);
      expect(predicted.uncertaintyRadiusMeters).toBeGreaterThan(0);
    }
  });
});

describe("ImmFilter2D (Bar-Shalom Pre-Update Likelihood & Tangent-Plane Velocity)", () => {
  it("computes true meters/sec speed and cosine-corrected NE heading without latitude skew", () => {
    const imm = new ImmFilter2D();
    // Move due NE (45° true): ~50 m/s North + ~50 m/s East at lat 50°N (cos 50° ≈ 0.6428)
    const lat0 = 50.0;
    const lon0 = 30.0;
    const dLatPerSec = 50 / 111_139;
    const dLonPerSec = 50 / (111_139 * Math.cos((lat0 * Math.PI) / 180));

    let res = imm.update(0, lat0, lon0);
    for (let s = 1; s <= 12; s++) {
      res = imm.update(s * 1000, lat0 + dLatPerSec * s, lon0 + dLonPerSec * s);
    }

    // True speed = hypot(50, 50) ≈ 70.7 m/s (NOT 0.0 deg/s!)
    expect(res.speedMs).toBeGreaterThan(55);
    expect(res.speedMs).toBeLessThan(85);
    // True heading = 45° NE (uncorrected atan2(dLon, dLat) would skew to ~57°!)
    expect(res.headingDeg).toBeGreaterThan(40);
    expect(res.headingDeg).toBeLessThan(50);
    // Constant-velocity straight flight favors CV model
    expect(res.activeModel).toBe("CV");
    expect(res.cvProbability).toBeGreaterThan(0.6);
  });

  it("switches to CT model on a curved 90-deg Shahed turn and predicts curved arc", () => {
    const imm = new ImmFilter2D();
    const lat0 = 50.0;
    const lon0 = 30.0;
    const cosLat = Math.cos((lat0 * Math.PI) / 180);
    const speedMs = 50;
    const omegaRad = (3 * Math.PI) / 180; // +3 deg/s clockwise (North 0° -> East 90°)
    const radiusM = speedMs / omegaRad;

    // Straight lead-in (-6s..0s heading North) so initial velocity settles, then 90° clockwise curve over 30s
    let res = imm.update(0, lat0 - (6 * speedMs) / 111_139, lon0, 35);
    for (let t = 2; t <= 6; t += 2) {
      res = imm.update(t * 1000, lat0 - ((6 - t) * speedMs) / 111_139, lon0, 35);
    }
    for (let t = 2; t <= 30; t += 2) {
      const ang = omegaRad * t;
      const xEastM = radiusM * (1 - Math.cos(ang));
      const yNorthM = radiusM * Math.sin(ang);
      const lat = lat0 + yNorthM / 111_139;
      const lon = lon0 + xEastM / (111_139 * cosLat);
      res = imm.update((6 + t) * 1000, lat, lon, 35);
    }

    expect(res.activeModel).toBe("CT");
    expect(res.ctProbability).toBeGreaterThan(0.55);
    expect(res.turnRateDegPerSec).toBeGreaterThan(0.8);
    expect(res.headingDeg).toBeGreaterThan(75);
    expect(res.headingDeg).toBeLessThan(105);

    const pred = imm.predict(39_000);
    expect(pred).not.toBeNull();
    expect(pred!.lon).toBeGreaterThan(res.lon);
    // Turning clockwise past 90° rotates velocity southwards (velocityLat < 0)
    expect(pred!.velocityLat).toBeLessThan(res.velocityLat);
  });

  it("adapts spatial uncertainty radius accurately to measurementAccuracyMeters", () => {
    const preciseImm = new ImmFilter2D();
    const resPrecise = preciseImm.update(0, 50.2, 30.4, 50);

    const wideImm = new ImmFilter2D();
    const resWide = wideImm.update(0, 50.2, 30.4, 3500);

    expect(resPrecise.uncertaintyRadiusMeters).toBeLessThan(500);
    expect(resWide.uncertaintyRadiusMeters).toBeGreaterThan(2500);
  });
});

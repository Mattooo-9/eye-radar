import { KalmanFilter2D, type FilterResult } from "./kalman.js";

export interface ImmResult {
  lat: number;
  lon: number;
  velocityLat: number;
  velocityLon: number;
  headingDeg: number;
  speedMs: number;
  uncertaintyRadiusMeters: number;
  covLat: number;
  covLon: number;
  cvProbability: number;
  ctProbability: number;
  activeModel: "CV" | "CT";
}

/**
 * Interacting Multiple Model (IMM) Filter
 * Blends Constant Velocity (CV - straight line flight)
 * and Coordinated Turn (CT - evasive maneuvers, river following, doglegs)
 */
export class ImmFilter2D {
  // Model 1: Constant Velocity (low process noise = smooth straight trajectory)
  private readonly cvFilter = new KalmanFilter2D(0.000008, 0.00002);
  // Model 2: Coordinated Turn (higher process noise = responsive to turns)
  private readonly ctFilter = new KalmanFilter2D(0.00005, 0.00002);

  // Model probabilities (initialized equally)
  private muCv = 0.65;
  private muCt = 0.35;

  // Markov Transition Probability Matrix: P = [[p11, p12], [p21, p22]]
  private readonly pCvCv = 0.85; // probability of staying CV
  private readonly pCvCt = 0.15; // probability of switching from CV to CT
  private readonly pCtCt = 0.75; // probability of staying CT
  private readonly pCtCv = 0.25; // probability of switching from CT to CV

  private lastTime = 0;

  reset(): void {
    this.cvFilter.reset();
    this.ctFilter.reset();
    this.muCv = 0.65;
    this.muCt = 0.35;
    this.lastTime = 0;
  }

  update(timestamp: number, lat: number, lon: number): ImmResult {
    // 1. Model interaction / mixing
    const cBarCv = this.pCvCv * this.muCv + this.pCtCv * this.muCt;
    const cBarCt = this.pCvCt * this.muCv + this.pCtCt * this.muCt;

    // 2. Pre-update innovation likelihoods (true Bar-Shalom normalized 2D Gaussian PDF before state update)
    const innCv = this.cvFilter.peekInnovation(timestamp, lat, lon);
    const innCt = this.ctFilter.peekInnovation(timestamp, lat, lon);

    // 3. Individual model updates
    const resCv = this.cvFilter.update(timestamp, lat, lon);
    const resCt = this.ctFilter.update(timestamp, lat, lon);

    // 4. Update model probabilities from pre-update innovation likelihoods
    if (innCv && innCt) {
      const likelihoodCv = Math.max(
        1e-12,
        (1 / (2 * Math.PI * innCv.innovationVarMetersSq)) *
          Math.exp(-innCv.distSqMeters / (2 * innCv.innovationVarMetersSq))
      );
      const likelihoodCt = Math.max(
        1e-12,
        (1 / (2 * Math.PI * innCt.innovationVarMetersSq)) *
          Math.exp(-innCt.distSqMeters / (2 * innCt.innovationVarMetersSq))
      );
      const rawMuCv = likelihoodCv * cBarCv;
      const rawMuCt = likelihoodCt * cBarCt;
      const totalLikelihood = rawMuCv + rawMuCt || 1;

      this.muCv = Math.min(0.95, Math.max(0.05, rawMuCv / totalLikelihood));
      this.muCt = 1 - this.muCv;
    }

    // 5. State fusion (weighted combination of estimates)
    const fusedLat = this.muCv * resCv.lat + this.muCt * resCt.lat;
    const fusedLon = this.muCv * resCv.lon + this.muCt * resCt.lon;
    const fusedVLat = this.muCv * resCv.velocityLat + this.muCt * resCt.velocityLat;
    const fusedVLon = this.muCv * resCv.velocityLon + this.muCt * resCt.velocityLon;

    // Convert geographic angular velocity (deg/s) into true local tangent-plane velocity (m/s)
    // so speedMs is accurate in m/s and east-west heading has zero cos(lat) distortion!
    const vNorthMs = fusedVLat * 111_139;
    const vEastMs = fusedVLon * 111_139 * (Math.cos((fusedLat * Math.PI) / 180) || 1);
    const speedMs = Math.hypot(vNorthMs, vEastMs);
    let headingDeg = (Math.atan2(vEastMs, vNorthMs) * 180) / Math.PI;
    if (headingDeg < 0) headingDeg += 360;

    const fusedUncertainty = Math.round(
      Math.sqrt(this.muCv * (resCv.uncertaintyRadiusMeters ** 2) + this.muCt * (resCt.uncertaintyRadiusMeters ** 2))
    );

    const fusedCovLat = this.muCv * resCv.covLat + this.muCt * resCt.covLat;
    const fusedCovLon = this.muCv * resCv.covLon + this.muCt * resCt.covLon;

    this.lastTime = timestamp;

    return {
      lat: Math.round(fusedLat * 1_000_000) / 1_000_000,
      lon: Math.round(fusedLon * 1_000_000) / 1_000_000,
      velocityLat: fusedVLat,
      velocityLon: fusedVLon,
      headingDeg: Math.round(headingDeg * 10) / 10,
      speedMs: Math.round(speedMs * 10) / 10,
      uncertaintyRadiusMeters: fusedUncertainty,
      covLat: fusedCovLat,
      covLon: fusedCovLon,
      cvProbability: Math.round(this.muCv * 100) / 100,
      ctProbability: Math.round(this.muCt * 100) / 100,
      activeModel: this.muCv >= 0.5 ? "CV" : "CT"
    };
  }

  predict(timestamp: number): FilterResult | null {
    const predCv = this.cvFilter.predict(timestamp);
    const predCt = this.ctFilter.predict(timestamp);
    if (!predCv || !predCt) return predCv || predCt;

    return {
      lat: this.muCv * predCv.lat + this.muCt * predCt.lat,
      lon: this.muCv * predCv.lon + this.muCt * predCt.lon,
      velocityLat: this.muCv * predCv.velocityLat + this.muCt * predCt.velocityLat,
      velocityLon: this.muCv * predCv.velocityLon + this.muCt * predCt.velocityLon,
      uncertaintyRadiusMeters: Math.round(
        Math.sqrt(this.muCv * (predCv.uncertaintyRadiusMeters ** 2) + this.muCt * (predCt.uncertaintyRadiusMeters ** 2))
      ),
      covLat: this.muCv * predCv.covLat + this.muCt * predCt.covLat,
      covLon: this.muCv * predCv.covLon + this.muCt * predCt.covLon
    };
  }
}

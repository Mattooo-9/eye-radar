import type { FilterResult } from "./kalman.js";
import { immPredictAndUpdateWasm } from "../../common/fastGeoKernel.js";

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
  turnRateDegPerSec: number;
}

const DEG_TO_M_LAT = 111_139;
const MAX_OMEGA_RAD_S = 0.14; // ~8 deg/s physical turn cap for tactical UAVs/aircraft

function symmetrize4(p: number[][]): number[][] {
  const out = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0]
  ];
  for (let i = 0; i < 4; i++) {
    for (let j = i; j < 4; j++) {
      const val = 0.5 * (p[i][j] + p[j][i]);
      out[i][j] = val;
      out[j][i] = val;
    }
    if (out[i][i] < 1e-6) out[i][i] = 1e-6;
  }
  return out;
}

function matMul4(a: number[][], b: number[][]): number[][] {
  const out = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0]
  ];
  for (let i = 0; i < 4; i++) {
    for (let k = 0; k < 4; k++) {
      const aik = a[i][k];
      if (aik === 0) continue;
      for (let j = 0; j < 4; j++) {
        out[i][j] += aik * b[k][j];
      }
    }
  }
  return out;
}

function matMul4TransposeB(a: number[][], b: number[][]): number[][] {
  const out = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0]
  ];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += a[i][k] * b[j][k];
      }
      out[i][j] = sum;
    }
  }
  return out;
}

function predictCvState(x: number[], dt: number): { xPred: number[]; F: number[][] } {
  const xPred = [x[0] + x[2] * dt, x[1] + x[3] * dt, x[2], x[3]];
  const F = [
    [1, 0, dt, 0],
    [0, 1, 0, dt],
    [0, 0, 1, 0],
    [0, 0, 0, 1]
  ];
  return { xPred, F };
}

/**
 * Exact 2D Coordinated Turn kinematic step in local ENU meters.
 * Compass convention: +omega turns clockwise (North +y -> East +x).
 */
function predictCtState(x: number[], dt: number, omega: number): { xPred: number[]; F: number[][] } {
  const wDt = omega * dt;
  if (Math.abs(wDt) < 1e-4) {
    return predictCvState(x, dt);
  }
  const s = Math.sin(wDt);
  const c = Math.cos(wDt);
  const sOverW = s / omega;
  const oneMinusCOverW = (1 - c) / omega;

  const vx = x[2];
  const vy = x[3];
  const xPred = [
    x[0] + vx * sOverW + vy * oneMinusCOverW,
    x[1] - vx * oneMinusCOverW + vy * sOverW,
    vx * c + vy * s,
    -vx * s + vy * c
  ];
  const F = [
    [1, 0, sOverW, oneMinusCOverW],
    [0, 1, -oneMinusCOverW, sOverW],
    [0, 0, c, s],
    [0, 0, -s, c]
  ];
  return { xPred, F };
}

function processNoiseQ(qDensity: number, dt: number): number[][] {
  const dt2 = dt * dt;
  const dt3 = dt2 * dt;
  const qPos = (qDensity * dt3) / 3;
  const qCross = (qDensity * dt2) / 2;
  const qVel = qDensity * dt;
  return [
    [qPos, 0, qCross, 0],
    [0, qPos, 0, qCross],
    [qCross, 0, qVel, 0],
    [0, qCross, 0, qVel]
  ];
}

function mixModelState(
  mu1: number,
  mu2: number,
  x1: number[],
  p1: number[][],
  x2: number[],
  p2: number[][]
): { xMixed: number[]; pMixed: number[][] } {
  const xMixed = [
    mu1 * x1[0] + mu2 * x2[0],
    mu1 * x1[1] + mu2 * x2[1],
    mu1 * x1[2] + mu2 * x2[2],
    mu1 * x1[3] + mu2 * x2[3]
  ];
  const d1 = [x1[0] - xMixed[0], x1[1] - xMixed[1], x1[2] - xMixed[2], x1[3] - xMixed[3]];
  const d2 = [x2[0] - xMixed[0], x2[1] - xMixed[1], x2[2] - xMixed[2], x2[3] - xMixed[3]];
  const pMixed = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0]
  ];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      pMixed[i][j] =
        mu1 * (p1[i][j] + d1[i] * d1[j]) +
        mu2 * (p2[i][j] + d2[i] * d2[j]);
    }
  }
  return { xMixed, pMixed: symmetrize4(pMixed) };
}

function kalmanUpdateEnu(
  xPred: number[],
  pPred: number[][],
  zx: number,
  zy: number,
  rAxisSq: number
): {
  xPost: number[];
  pPost: number[][];
  mahaSq: number;
  sqrtDet: number;
} {
  const rx = zx - xPred[0];
  const ry = zy - xPred[1];
  const s00 = Math.max(1, pPred[0][0] + rAxisSq);
  const s01 = pPred[0][1];
  const s11 = Math.max(1, pPred[1][1] + rAxisSq);
  const det = Math.max(1e-6, s00 * s11 - s01 * s01);
  const inv00 = s11 / det;
  const inv01 = -s01 / det;
  const inv11 = s00 / det;

  const mahaSq = Math.max(0, rx * rx * inv00 + 2 * rx * ry * inv01 + ry * ry * inv11);
  const sqrtDet = Math.sqrt(det);

  // K = P_pred[:, 0:2] * S^-1 (4x2)
  const k00 = pPred[0][0] * inv00 + pPred[0][1] * inv01;
  const k01 = pPred[0][0] * inv01 + pPred[0][1] * inv11;
  const k10 = pPred[1][0] * inv00 + pPred[1][1] * inv01;
  const k11 = pPred[1][0] * inv01 + pPred[1][1] * inv11;
  const k20 = pPred[2][0] * inv00 + pPred[2][1] * inv01;
  const k21 = pPred[2][0] * inv01 + pPred[2][1] * inv11;
  const k30 = pPred[3][0] * inv00 + pPred[3][1] * inv01;
  const k31 = pPred[3][0] * inv01 + pPred[3][1] * inv11;

  const xPost = [
    xPred[0] + k00 * rx + k01 * ry,
    xPred[1] + k10 * rx + k11 * ry,
    xPred[2] + k20 * rx + k21 * ry,
    xPred[3] + k30 * rx + k31 * ry
  ];

  // I - K*H (4x4)
  const iMinusKH = [
    [1 - k00, -k01, 0, 0],
    [-k10, 1 - k11, 0, 0],
    [-k20, -k21, 1, 0],
    [-k30, -k31, 0, 1]
  ];
  // Joseph form: (I - KH) P (I - KH)^T + K R K^T keeps covariance strictly symmetric PSD
  const josephLeft = matMul4TransposeB(matMul4(iMinusKH, pPred), iMinusKH);
  const kCols = [
    [k00, k01],
    [k10, k11],
    [k20, k21],
    [k30, k31]
  ];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      josephLeft[i][j] += rAxisSq * (kCols[i][0] * kCols[j][0] + kCols[i][1] * kCols[j][1]);
    }
  }

  return {
    xPost,
    pPost: symmetrize4(josephLeft),
    mahaSq,
    sqrtDet
  };
}

/**
 * Genuine 2-Model Bar-Shalom Interacting Multiple Model (IMM) Filter in local ENU meters:
 * - Model 1 (CV): Smooth Constant-Velocity straight-flight dynamics (qCv = 0.2 m²/s³)
 * - Model 2 (CT): Exact curved Coordinated-Turn arc dynamics with online omega estimation (qCt = 2.5 m²/s³)
 * Handles straight cruises AND sharp maneuvering/weaving UAV turns with true mode interaction mixing.
 */
export class ImmFilter2D {
  private readonly qCv = 0.12;
  private readonly qCt = 1.8;

  // Model probabilities
  private muCv = 0.65;
  private muCt = 0.35;

  // Markov Transition Probability Matrix: P = [[p11, p12], [p21, p22]]
  private readonly pCvCv = 0.92;
  private readonly pCvCt = 0.08;
  private readonly pCtCt = 0.85;
  private readonly pCtCv = 0.15;

  private originLat = 0;
  private originLon = 0;
  private cosOriginLat = 1;
  private initialized = false;
  private lastTime = 0;

  private xCv: number[] = [0, 0, 0, 0];
  private pCv: number[][] = [];
  private xCt: number[] = [0, 0, 0, 0];
  private pCt: number[][] = [];
  private omegaRadS = 0;
  private prevCtHeadingRad: number | null = null;

  reset(): void {
    this.muCv = 0.65;
    this.muCt = 0.35;
    this.originLat = 0;
    this.originLon = 0;
    this.cosOriginLat = 1;
    this.initialized = false;
    this.lastTime = 0;
    this.xCv = [0, 0, 0, 0];
    this.pCv = [];
    this.xCt = [0, 0, 0, 0];
    this.pCt = [];
    this.omegaRadS = 0;
    this.prevCtHeadingRad = null;
  }

  private toEnu(lat: number, lon: number): { x: number; y: number } {
    return {
      x: (lon - this.originLon) * DEG_TO_M_LAT * this.cosOriginLat,
      y: (lat - this.originLat) * DEG_TO_M_LAT
    };
  }

  private toGeo(x: number, y: number): { lat: number; lon: number } {
    return {
      lat: this.originLat + y / DEG_TO_M_LAT,
      lon: this.originLon + x / (DEG_TO_M_LAT * this.cosOriginLat)
    };
  }

  update(timestamp: number, lat: number, lon: number, measurementAccuracyMeters = 120): ImmResult {
    const safeAcc = Number.isFinite(measurementAccuracyMeters) ? measurementAccuracyMeters : 120;
    const sigmaMeas = Math.max(30, Math.min(15_000, safeAcc));
    const rAxisSq = (sigmaMeas * sigmaMeas) / 2;

    if (!this.initialized) {
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(timestamp)) {
        return {
          lat: 0,
          lon: 0,
          velocityLat: 0,
          velocityLon: 0,
          headingDeg: -1,
          speedMs: 0,
          uncertaintyRadiusMeters: 5000,
          covLat: 0,
          covLon: 0,
          cvProbability: 0.65,
          ctProbability: 0.35,
          activeModel: "CV",
          turnRateDegPerSec: 0
        };
      }
      this.originLat = lat;
      this.originLon = lon;
      this.cosOriginLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
      this.initialized = true;
      this.lastTime = timestamp;

      const initPosVar = Math.max(2500, rAxisSq);
      const initVelVar = 300 * 300;
      const makeInitP = (): number[][] => [
        [initPosVar, 0, 0, 0],
        [0, initPosVar, 0, 0],
        [0, 0, initVelVar, 0],
        [0, 0, 0, initVelVar]
      ];
      this.xCv = [0, 0, 0, 0];
      this.pCv = makeInitP();
      this.xCt = [0, 0, 0, 0];
      this.pCt = makeInitP();
      this.omegaRadS = 0;

      const degToMLon = DEG_TO_M_LAT * this.cosOriginLat;
      const rad = Math.max(200, Math.min(50_000, Math.sqrt(initPosVar * 2)));
      return {
        lat,
        lon,
        velocityLat: 0,
        velocityLon: 0,
        headingDeg: -1,
        speedMs: 0,
        uncertaintyRadiusMeters: Math.round(rad),
        covLat: initPosVar / (DEG_TO_M_LAT ** 2),
        covLon: initPosVar / (degToMLon ** 2),
        cvProbability: Math.round(this.muCv * 100) / 100,
        ctProbability: Math.round(this.muCt * 100) / 100,
        activeModel: this.muCv >= 0.5 ? "CV" : "CT",
        turnRateDegPerSec: 0
      };
    }

    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(timestamp)) {
      const { lat: fusedLat, lon: fusedLon } = this.toGeo(this.xCv[0], this.xCv[1]);
      return {
        lat: fusedLat,
        lon: fusedLon,
        velocityLat: 0,
        velocityLon: 0,
        headingDeg: -1,
        speedMs: 0,
        uncertaintyRadiusMeters: 5000,
        covLat: 0,
        covLon: 0,
        cvProbability: Math.round(this.muCv * 100) / 100,
        ctProbability: Math.round(this.muCt * 100) / 100,
        activeModel: this.muCv >= 0.5 ? "CV" : "CT",
        turnRateDegPerSec: 0
      };
    }

    const rawDt = (timestamp - this.lastTime) / 1000;
    const isOutOfOrder = rawDt < 0;
    const dt = Math.min(120, Math.max(rawDt, 0.1));
    const { x: zx, y: zy } = this.toEnu(lat, lon);

    // 1. Bar-Shalom Model Interaction / Mixing
    const cBarCv = Math.max(1e-6, this.pCvCv * this.muCv + this.pCtCv * this.muCt);
    const cBarCt = Math.max(1e-6, this.pCvCt * this.muCv + this.pCtCt * this.muCt);

    const muCvGivenCv = (this.pCvCv * this.muCv) / cBarCv;
    const muCtGivenCv = (this.pCtCv * this.muCt) / cBarCv;
    const muCvGivenCt = (this.pCvCt * this.muCv) / cBarCt;
    const muCtGivenCt = (this.pCtCt * this.muCt) / cBarCt;

    const mixedCv = mixModelState(muCvGivenCv, muCtGivenCv, this.xCv, this.pCv, this.xCt, this.pCt);
    const mixedCt = mixModelState(muCvGivenCt, muCtGivenCt, this.xCv, this.pCv, this.xCt, this.pCt);

    // 2. Model-Conditioned Prediction & Filtering via compiled Rust WASM engine (with exact JS fallback)
    const runModelStep = (
      xMixed: number[],
      pMixed: number[][],
      omega: number,
      qDensity: number
    ): { xPost: number[]; pPost: number[][]; mahaSq: number; sqrtDet: number } => {
      const wasmStep = immPredictAndUpdateWasm(xMixed, pMixed, dt, omega, qDensity, zx, zy, rAxisSq);
      if (wasmStep) return wasmStep;
      const step = Math.abs(omega * dt) < 1e-4 ? predictCvState(xMixed, dt) : predictCtState(xMixed, dt, omega);
      const qMat = processNoiseQ(qDensity, dt);
      const pPred = symmetrize4(
        matMul4TransposeB(matMul4(step.F, pMixed), step.F).map((row, i) =>
          row.map((val, j) => val + qMat[i][j])
        )
      );
      return kalmanUpdateEnu(step.xPred, pPred, zx, zy, rAxisSq);
    };

    const updCv = runModelStep(mixedCv.xMixed, mixedCv.pMixed, 0, this.qCv);
    const updCt = runModelStep(mixedCt.xMixed, mixedCt.pMixed, this.omegaRadS, this.qCt);

    // 3. Critically damped online turn-rate omega estimation across pre-mixing CT headings
    const postSpeedCt = Math.hypot(updCt.xPost[2], updCt.xPost[3]);
    if (postSpeedCt >= 8 && dt <= 120) {
      const hPost = Math.atan2(updCt.xPost[2], updCt.xPost[3]);
      if (this.prevCtHeadingRad !== null) {
        let dHeading = ((hPost - this.prevCtHeadingRad + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
        if (dHeading > Math.PI) dHeading -= 2 * Math.PI;
        const instOmega = Math.max(-MAX_OMEGA_RAD_S, Math.min(MAX_OMEGA_RAD_S, dHeading / dt));
        this.omegaRadS = Math.max(
          -MAX_OMEGA_RAD_S,
          Math.min(MAX_OMEGA_RAD_S, 0.72 * this.omegaRadS + 0.28 * instOmega)
        );
      }
      this.prevCtHeadingRad = hPost;
    } else if (dt > 120 || postSpeedCt < 8) {
      this.omegaRadS *= 0.5;
      this.prevCtHeadingRad = null;
    }

    this.xCv = updCv.xPost;
    this.pCv = updCv.pPost;
    this.xCt = updCt.xPost;
    this.pCt = updCt.pPost;
    this.lastTime = isOutOfOrder ? this.lastTime : timestamp;

    // 4. Model Probability Update (exact normalized 2D Gaussian Mahalanobis innovation PDFs)
    const expCv = Math.exp(-0.5 * Math.min(80, updCv.mahaSq));
    const expCt = Math.exp(-0.5 * Math.min(80, updCt.mahaSq));
    const likelihoodCv = Math.max(1e-18, (1 / (2 * Math.PI * updCv.sqrtDet)) * expCv);
    const likelihoodCt = Math.max(1e-18, (1 / (2 * Math.PI * updCt.sqrtDet)) * expCt);

    const rawMuCv = likelihoodCv * cBarCv;
    const rawMuCt = likelihoodCt * cBarCt;
    const norm = rawMuCv + rawMuCt || 1;

    this.muCv = Math.min(0.95, Math.max(0.05, rawMuCv / norm));
    this.muCt = 1 - this.muCv;

    // 5. Overall IMM State & Covariance Fusion
    const fusedX = [
      this.muCv * this.xCv[0] + this.muCt * this.xCt[0],
      this.muCv * this.xCv[1] + this.muCt * this.xCt[1],
      this.muCv * this.xCv[2] + this.muCt * this.xCt[2],
      this.muCv * this.xCv[3] + this.muCt * this.xCt[3]
    ];
    const dCv0 = this.xCv[0] - fusedX[0];
    const dCv1 = this.xCv[1] - fusedX[1];
    const dCt0 = this.xCt[0] - fusedX[0];
    const dCt1 = this.xCt[1] - fusedX[1];

    const fusedVarX = Math.max(
      0,
      this.muCv * (this.pCv[0][0] + dCv0 * dCv0) + this.muCt * (this.pCt[0][0] + dCt0 * dCt0)
    );
    const fusedVarY = Math.max(
      0,
      this.muCv * (this.pCv[1][1] + dCv1 * dCv1) + this.muCt * (this.pCt[1][1] + dCt1 * dCt1)
    );

    const { lat: fusedLat, lon: fusedLon } = this.toGeo(fusedX[0], fusedX[1]);
    const vx = fusedX[2];
    const vy = fusedX[3];
    const speedMs = Math.hypot(vx, vy);
    let headingDeg = -1;
    if (speedMs > 0.5) {
      headingDeg = (Math.atan2(vx, vy) * 180) / Math.PI;
      if (headingDeg < 0) headingDeg += 360;
      headingDeg = ((Math.round(headingDeg * 10) / 10) % 360 + 360) % 360;
    }

    const uncertaintyRadiusMeters = Math.round(
      Math.max(200, Math.min(50_000, Math.sqrt(fusedVarX + fusedVarY)))
    );
    const degToMLon = DEG_TO_M_LAT * this.cosOriginLat;
    const effectiveTurnRateDegPerSec =
      Math.round(((this.muCt * this.omegaRadS * 180) / Math.PI) * 100) / 100;

    return {
      lat: Math.round(fusedLat * 1_000_000) / 1_000_000,
      lon: Math.round(fusedLon * 1_000_000) / 1_000_000,
      velocityLat: vy / DEG_TO_M_LAT,
      velocityLon: vx / degToMLon,
      headingDeg,
      speedMs: Math.round(speedMs * 10) / 10,
      uncertaintyRadiusMeters,
      covLat: fusedVarY / (DEG_TO_M_LAT ** 2),
      covLon: fusedVarX / (degToMLon ** 2),
      cvProbability: Math.round(this.muCv * 100) / 100,
      ctProbability: Math.round(this.muCt * 100) / 100,
      activeModel: this.muCv >= 0.5 ? "CV" : "CT",
      turnRateDegPerSec: effectiveTurnRateDegPerSec
    };
  }

  predict(timestamp: number): FilterResult | null {
    if (!this.initialized || !Number.isFinite(timestamp)) return null;
    const rawDt = (timestamp - this.lastTime) / 1000;
    const dt = Math.min(120, Math.max(rawDt, 0.1));

    const stepCv = predictCvState(this.xCv, dt);
    const qMatCv = processNoiseQ(this.qCv, dt);
    const pPredCv = symmetrize4(
      matMul4TransposeB(matMul4(stepCv.F, this.pCv), stepCv.F).map((row, i) =>
        row.map((val, j) => val + qMatCv[i][j])
      )
    );

    const stepCt = predictCtState(this.xCt, dt, this.omegaRadS);
    const qMatCt = processNoiseQ(this.qCt, dt);
    const pPredCt = symmetrize4(
      matMul4TransposeB(matMul4(stepCt.F, this.pCt), stepCt.F).map((row, i) =>
        row.map((val, j) => val + qMatCt[i][j])
      )
    );

    const fusedX = [
      this.muCv * stepCv.xPred[0] + this.muCt * stepCt.xPred[0],
      this.muCv * stepCv.xPred[1] + this.muCt * stepCt.xPred[1],
      this.muCv * stepCv.xPred[2] + this.muCt * stepCt.xPred[2],
      this.muCv * stepCv.xPred[3] + this.muCt * stepCt.xPred[3]
    ];
    const dCv0 = stepCv.xPred[0] - fusedX[0];
    const dCv1 = stepCv.xPred[1] - fusedX[1];
    const dCt0 = stepCt.xPred[0] - fusedX[0];
    const dCt1 = stepCt.xPred[1] - fusedX[1];

    const fusedVarX = Math.max(
      0,
      this.muCv * (pPredCv[0][0] + dCv0 * dCv0) + this.muCt * (pPredCt[0][0] + dCt0 * dCt0)
    );
    const fusedVarY = Math.max(
      0,
      this.muCv * (pPredCv[1][1] + dCv1 * dCv1) + this.muCt * (pPredCt[1][1] + dCt1 * dCt1)
    );

    const { lat, lon } = this.toGeo(fusedX[0], fusedX[1]);
    const degToMLon = DEG_TO_M_LAT * this.cosOriginLat;
    return {
      lat,
      lon,
      velocityLat: fusedX[3] / DEG_TO_M_LAT,
      velocityLon: fusedX[2] / degToMLon,
      uncertaintyRadiusMeters: Math.round(
        Math.max(200, Math.min(50_000, Math.sqrt(fusedVarX + fusedVarY)))
      ),
      covLat: fusedVarY / (DEG_TO_M_LAT ** 2),
      covLon: fusedVarX / (degToMLon ** 2)
    };
  }
}

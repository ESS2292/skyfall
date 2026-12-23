"use strict";

/**
 * Phase 19 (Upgrade 20) — 6-Tier Semantic UI Target Resolution Engine.
 *
 * Strictly enforces target-resolution priority:
 *  1. Exact Browser DOM identity (`dom`)
 *  2. Native Windows UIA control identity (`uia`)
 *  3. Native WinRT OCR text & bounds (`ocr`)
 *  4. Previously verified target identity (`prior_target`)
 *  5. Local image patch analysis (`local_image_patch` via `patchMad` / `patchMatches`)
 *  6. Budgeted AI vision escalation (`vision_escalation`, ONLY when Tiers 1–5 miss and allowed)
 *
 * Invariants:
 *  - Maintains stable `targetId`, numeric `confidence` (0..1), `bounds`, and `stateVersion`.
 *  - NEVER guesses between ambiguous consequential targets (e.g. two "Delete" or "Submit" controls).
 */

const crypto = require("node:crypto");
const { patchMad } = require("./guard");
const { isRiskyControlName } = require("./router");

const TIER_ORDER = Object.freeze({
  DOM: 1,
  UIA: 2,
  OCR: 3,
  PRIOR_TARGET: 4,
  LOCAL_IMAGE: 5,
  VISION_AI: 6,
});

function normalizeLabel(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function scoreLabelMatch(queryNorm, candidateRaw, { idRaw = "" } = {}) {
  const cand = normalizeLabel(candidateRaw);
  const idNorm = normalizeLabel(idRaw);
  if (!queryNorm) return 0;
  if (cand === queryNorm) return 0.99;
  if (idNorm && idNorm === queryNorm) return 0.97;
  if (cand.startsWith(queryNorm + " ") || cand.startsWith(queryNorm)) return 0.91;
  if (cand.split(/\s+/).includes(queryNorm)) return 0.87;
  if (cand.includes(queryNorm)) return 0.80;
  if (idNorm && idNorm.includes(queryNorm)) return 0.76;

  // Token overlap score for multi-word queries
  const qTokens = queryNorm.split(/\s+/).filter((t) => t.length >= 2);
  if (qTokens.length > 1 && cand) {
    const matched = qTokens.filter((t) => cand.includes(t)).length;
    if (matched === qTokens.length) return 0.84;
    if (matched >= Math.ceil(qTokens.length * 0.75)) return 0.73;
  }
  return 0;
}

function makeTargetId(source, appName, role, label, locator) {
  const raw = `${source}|${normalizeLabel(appName)}|${normalizeLabel(role)}|${normalizeLabel(label)}|${String(locator ?? "")}`;
  const hash = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 12);
  return `tgt_${source}_${hash}`;
}

function normalizeBounds(obj) {
  if (!obj) return null;
  const src = obj.rect || obj.bounds || obj;
  const x = Number(src.x);
  const y = Number(src.y);
  const w = Number(src.w);
  const h = Number(src.h);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const width = Number.isFinite(w) && w > 0 ? Math.round(w) : 1;
  const height = Number.isFinite(h) && h > 0 ? Math.round(h) : 1;
  const rx = Math.round(x);
  const ry = Math.round(y);
  return {
    x: rx,
    y: ry,
    w: width,
    h: height,
    cx: Number.isFinite(Number(obj.cx)) ? Math.round(Number(obj.cx)) : Math.round(rx + width / 2),
    cy: Number.isFinite(Number(obj.cy)) ? Math.round(Number(obj.cy)) : Math.round(ry + height / 2),
  };
}

class SemanticTargetResolver {
  constructor({
    minConfidence = 0.72,
    ambiguityMargin = 0.08,
    maxPriorTargets = 64,
    maxPriorAgeMs = 15000,
    now = () => Date.now(),
  } = {}) {
    this.minConfidence = minConfidence;
    this.ambiguityMargin = ambiguityMargin;
    this.maxPriorTargets = maxPriorTargets;
    this.maxPriorAgeMs = maxPriorAgeMs;
    this.now = now;
    this.priorTargets = new Map(); // key `${appNorm}::${queryNorm}` -> verified target record
  }

  _priorKey(appName, query) {
    return `${normalizeLabel(appName || "global")}::${normalizeLabel(query)}`;
  }

  rememberVerifiedTarget(query, target, { appName = "", hwnd = 0, windowId = "", displayEpoch = 0 } = {}) {
    if (!query || !target || !target.bounds) return;
    // Never cache password controls
    if (target.isPassword) return;
    const key = this._priorKey(appName || target.appName, query);
    if (this.priorTargets.size >= this.maxPriorTargets && !this.priorTargets.has(key)) {
      const oldest = this.priorTargets.keys().next().value;
      if (oldest !== undefined) this.priorTargets.delete(oldest);
    }
    this.priorTargets.set(key, {
      targetId: target.targetId,
      label: target.label || "",
      role: target.role || "",
      appName: appName || target.appName || "",
      hwnd: Number(hwnd || target.hwnd || 0),
      windowId: String(windowId || target.windowId || ""),
      displayEpoch: Number(displayEpoch || 0),
      bounds: { ...target.bounds },
      locator: target.locator,
      stateVersion: target.stateVersion || 0,
      savedAt: this.now(),
    });
  }

  invalidateWindow(hwnd) {
    const h = Number(hwnd || 0);
    if (!h) return;
    for (const [k, v] of Array.from(this.priorTargets.entries())) {
      if (v.hwnd && v.hwnd === h) this.priorTargets.delete(k);
    }
  }

  invalidateApp(appName = "") {
    if (!appName) {
      this.priorTargets.clear();
      return;
    }
    const prefix = `${normalizeLabel(appName)}::`;
    for (const k of Array.from(this.priorTargets.keys())) {
      if (k.startsWith(prefix)) this.priorTargets.delete(k);
    }
  }

  _checkAmbiguity(candidates, { consequential = false } = {}) {
    if (!Array.isArray(candidates) || candidates.length < 2) return null;
    const top = candidates[0];
    const runnerUp = candidates[1];
    // Distinct spatial/identity controls with nearly identical confidence
    const sameSpot =
      top.bounds &&
      runnerUp.bounds &&
      Math.hypot(top.bounds.cx - runnerUp.bounds.cx, top.bounds.cy - runnerUp.bounds.cy) < 6;
    if (sameSpot) return null;

    if (consequential && top.confidence - runnerUp.confidence <= this.ambiguityMargin) {
      return {
        ok: false,
        ambiguous: true,
        consequential: true,
        error: "ambiguous_consequential_target",
        candidates: candidates.slice(0, 4),
        reply: `Refused to guess between ${candidates.length} matching consequential controls for "${top.label}" — please specify more precisely or use "show numbers".`,
      };
    }
    return null;
  }

  /**
   * Resolve `query` across the 6 semantic targeting tiers.
   */
  async resolve(
    query,
    {
      domElements = [],
      uiaElements = [],
      ocrMatches = [],
      fetchOcr = null,
      localPatchProbe = null, // { currentRgba, referenceRgba, width, height, candidateRects, maxMad }
      appName = "",
      hwnd = 0,
      windowId = "",
      displayEpoch = 0,
      invalidatedKeys = null, // Set of relocated/invalidated stable keys from SemanticPerceptionEngine
      windowBounds = null,
      stateVersion = 1,
      consequential = null,
      zeroCloudMode = false,
      rememberOnMatch = true,
    } = {}
  ) {
    const qNorm = normalizeLabel(query);
    if (!qNorm) {
      return { ok: false, error: "empty_target_query", tier: null, confidence: 0 };
    }

    const isConsequential =
      consequential !== null && consequential !== undefined
        ? Boolean(consequential)
        : isRiskyControlName(query);

    // ---------------- Tier 1: Exact Browser DOM Identity ----------------
    if (Array.isArray(domElements) && domElements.length > 0) {
      const domHits = [];
      for (const el of domElements) {
        if (!el || el.trapFlagged || el.type === "password") continue;
        const label = el.name || el.ariaLabel || el.text || el.placeholder || "";
        const idStr = el.domId || el.idAttr || "";
        const conf = scoreLabelMatch(qNorm, label, { idRaw: idStr });
        if (conf >= this.minConfidence) {
          const bounds = normalizeBounds(el);
          domHits.push({
            targetId: makeTargetId("dom", appName || "browser", el.role || el.tag || "dom", label, el.n ?? idStr),
            tier: TIER_ORDER.DOM,
            source: "dom",
            confidence: Number(conf.toFixed(3)),
            label: String(label || idStr),
            role: String(el.role || el.tag || "element"),
            locator: { domIndex: el.n ?? el.id, domId: idStr || null },
            bounds,
            appName: appName || "browser",
            stateVersion,
          });
        }
      }
      domHits.sort((a, b) => b.confidence - a.confidence);
      if (domHits.length > 0) {
        const amb = this._checkAmbiguity(domHits, { consequential: isConsequential || isRiskyControlName(domHits[0].label) });
        if (amb) return amb;
        const chosen = domHits[0];
        if (rememberOnMatch && chosen.bounds) {
          this.rememberVerifiedTarget(query, chosen, { appName, hwnd, windowId, displayEpoch });
        }
        return { ok: true, ...chosen, alternatives: domHits.slice(1, 5), modelRequests: 0 };
      }
    }

    // ---------------- Tier 2: Native Windows UIA Control Identity ----------------
    if (Array.isArray(uiaElements) && uiaElements.length > 0) {
      const uiaHits = [];
      for (const el of uiaElements) {
        if (!el || el.isPassword || el.enabled === false) continue;
        const label = el.title || el.name || el.text || "";
        const autoId = el.automationId || "";
        const conf = scoreLabelMatch(qNorm, label, { idRaw: autoId });
        if (conf >= this.minConfidence) {
          const bounds = normalizeBounds(el);
          uiaHits.push({
            targetId: makeTargetId("uia", appName, el.role || "control", label, autoId || el.n),
            tier: TIER_ORDER.UIA,
            source: "uia",
            confidence: Number(conf.toFixed(3)),
            label: String(label || autoId),
            role: String(el.role || "control"),
            locator: { n: el.n, automationId: autoId || null },
            bounds,
            appName,
            stateVersion,
          });
        }
      }
      uiaHits.sort((a, b) => b.confidence - a.confidence);
      if (uiaHits.length > 0) {
        const amb = this._checkAmbiguity(uiaHits, { consequential: isConsequential || isRiskyControlName(uiaHits[0].label) });
        if (amb) return amb;
        const chosen = uiaHits[0];
        if (rememberOnMatch && chosen.bounds) {
          this.rememberVerifiedTarget(query, chosen, { appName, hwnd, windowId, displayEpoch });
        }
        return { ok: true, ...chosen, alternatives: uiaHits.slice(1, 5), modelRequests: 0 };
      }
    }

    // ---------------- Tier 3: Native WinRT OCR Text & Bounds ----------------
    let ocrList = Array.isArray(ocrMatches) ? ocrMatches : [];
    if (!ocrList.length && typeof fetchOcr === "function") {
      const fetched = await fetchOcr(query).catch(() => null);
      if (fetched && Array.isArray(fetched.matches)) {
        ocrList = fetched.matches;
      } else if (fetched && Array.isArray(fetched.lines)) {
        ocrList = fetched.lines;
      }
    }
    if (ocrList.length > 0) {
      const ocrHits = [];
      for (const item of ocrList) {
        const text = item.text || item.title || "";
        const rawScore = Number(item.score);
        const conf =
          Number.isFinite(rawScore) && rawScore > 1
            ? Math.min(0.95, rawScore / 100)
            : scoreLabelMatch(qNorm, text);
        if (conf >= this.minConfidence) {
          const bounds = normalizeBounds(item);
          if (!bounds) continue;
          ocrHits.push({
            targetId: makeTargetId("ocr", appName, "text", text, `${bounds.cx},${bounds.cy}`),
            tier: TIER_ORDER.OCR,
            source: "ocr",
            confidence: Number(conf.toFixed(3)),
            label: String(text),
            role: "ocr_text",
            locator: { cx: bounds.cx, cy: bounds.cy },
            bounds,
            appName,
            stateVersion,
          });
        }
      }
      ocrHits.sort((a, b) => b.confidence - a.confidence);
      if (ocrHits.length > 0) {
        const amb = this._checkAmbiguity(ocrHits, { consequential: isConsequential || isRiskyControlName(ocrHits[0].label) });
        if (amb) return amb;
        const chosen = ocrHits[0];
        if (rememberOnMatch && chosen.bounds) {
          this.rememberVerifiedTarget(query, chosen, { appName, hwnd, windowId, displayEpoch });
        }
        return { ok: true, ...chosen, alternatives: ocrHits.slice(1, 5), modelRequests: 0 };
      }
    }

    // ---------------- Tier 4: Fresh Previously Verified Target Identity ----------------
    if (!isConsequential) {
      const priorKey = this._priorKey(appName, query);
      const prior = this.priorTargets.get(priorKey);
      if (prior && prior.bounds) {
        const expired = this.now() - (prior.savedAt || 0) > this.maxPriorAgeMs;
        const hwndMismatch = Boolean(hwnd && prior.hwnd && Number(hwnd) !== Number(prior.hwnd));
        const winIdMismatch = Boolean(windowId && prior.windowId && String(windowId) !== String(prior.windowId));
        const dispMismatch = Boolean(displayEpoch && prior.displayEpoch && Number(displayEpoch) !== Number(prior.displayEpoch));
        const relocated =
          invalidatedKeys instanceof Set &&
          (invalidatedKeys.has(`uia:${normalizeLabel(prior.role)}:${normalizeLabel(prior.label)}`) ||
            (prior.locator && prior.locator.automationId && invalidatedKeys.has(`auto:${normalizeLabel(prior.locator.automationId)}`)));
        if (expired || hwndMismatch || winIdMismatch || dispMismatch || relocated) {
          this.priorTargets.delete(priorKey);
        } else {
          const insideWindow =
            !windowBounds ||
            (prior.bounds.cx >= windowBounds.x &&
              prior.bounds.cx <= windowBounds.x + windowBounds.w &&
              prior.bounds.cy >= windowBounds.y &&
              prior.bounds.cy <= windowBounds.y + windowBounds.h);
          if (insideWindow) {
            return {
              ok: true,
              targetId: prior.targetId,
              tier: TIER_ORDER.PRIOR_TARGET,
              source: "prior_target",
              confidence: 0.75,
              label: prior.label,
              role: prior.role,
              locator: prior.locator,
              bounds: { ...prior.bounds },
              appName: prior.appName,
              hwnd: prior.hwnd,
              stateVersion,
              alternatives: [],
              modelRequests: 0,
            };
          }
          this.priorTargets.delete(priorKey);
        }
      }
    }

    // ---------------- Tier 5: Local Image Patch Analysis ----------------
    if (
      localPatchProbe &&
      localPatchProbe.currentRgba &&
      localPatchProbe.referenceRgba &&
      Array.isArray(localPatchProbe.candidateRects)
    ) {
      const maxMad = Number(localPatchProbe.maxMad) || 14;
      const patchHits = [];
      for (const rect of localPatchProbe.candidateRects) {
        const mad = patchMad(
          localPatchProbe.currentRgba,
          localPatchProbe.referenceRgba,
          localPatchProbe.width,
          localPatchProbe.height,
          rect
        );
        if (mad <= maxMad) {
          const conf = Math.max(0.72, Number((1 - mad / 64).toFixed(3)));
          const bounds = normalizeBounds(rect);
          patchHits.push({
            targetId: makeTargetId("patch", appName, "patch", query, `${bounds.cx},${bounds.cy}`),
            tier: TIER_ORDER.LOCAL_IMAGE,
            source: "local_image_patch",
            confidence: conf,
            mad,
            label: String(query),
            role: "image_patch",
            locator: { cx: bounds.cx, cy: bounds.cy },
            bounds,
            appName,
            stateVersion,
          });
        }
      }
      patchHits.sort((a, b) => b.confidence - a.confidence);
      if (patchHits.length > 0) {
        const amb = this._checkAmbiguity(patchHits, { consequential: isConsequential });
        if (amb) return amb;
        return { ok: true, ...patchHits[0], alternatives: patchHits.slice(1, 4), modelRequests: 0 };
      }
    }

    // ---------------- Tier 6: Budgeted AI Vision Escalation ----------------
    if (zeroCloudMode) {
      return {
        ok: false,
        tier: TIER_ORDER.VISION_AI,
        source: "vision_blocked_zero_cloud",
        requiresVisionEscalation: false,
        zeroCloudBlocked: true,
        confidence: 0,
        modelRequests: 0,
        error: "zero_cloud_target_unresolved",
        reply: `Local semantic tiers (DOM, UIA, OCR, Prior Target, Local Patch) could not find "${query}", and Zero-Cloud Mode blocked remote AI vision.`,
      };
    }

    return {
      ok: false,
      tier: TIER_ORDER.VISION_AI,
      source: "vision_escalation_required",
      requiresVisionEscalation: true,
      confidence: 0,
      modelRequests: 0,
      error: "requires_vision_escalation",
    };
  }
}

module.exports = {
  TIER_ORDER,
  SemanticTargetResolver,
  scoreLabelMatch,
  makeTargetId,
  normalizeBounds,
};

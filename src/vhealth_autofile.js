// [NO AUTO-APPROVE BUILD] auto-run is locked off: nothing can switch it on, so the
// watchdog / auto-skip chain never runs. Next, Analyze and Approve are one-step actions.
(function () {
    try {
        sessionStorage.setItem('mias_auto_running', 'false');
        var _set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) { if (k === 'mias_auto_running') v = 'false'; return _set.call(this, k, v); };
    } catch (e) { }
})();

// vhealth_autofile.js
// Anti-throttling hack: Fool the page into thinking it's always visible so it doesn't pause in background tabs
(function () {
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('anti_throttling.js');
    script.onload = function () { this.remove(); };
    document.documentElement.appendChild(script);
})();// Content script for the new vhealth.saveetha.com UI
// ASSISTANT MODE ONLY — Analyzes test values, selects grade, but NEVER auto-approves.

// LOCATION SPOOFING — Handled in page MAIN world at document_start by geo_spoof.js

// ==================================================================================
// PERFORMANCE UTILITIES — Throttle & Debounce to prevent lag on heavy pages
// ==================================================================================
function _miasThrottle(fn, delay) {
    let lastCall = 0;
    let timer = null;
    return function (...args) {
        const now = Date.now();
        const remaining = delay - (now - lastCall);
        if (remaining <= 0) {
            lastCall = now;
            fn.apply(this, args);
        } else if (!timer) {
            timer = setTimeout(() => {
                lastCall = Date.now();
                timer = null;
                fn.apply(this, args);
            }, remaining);
        }
    };
}

function _miasDebounce(fn, delay) {
    let timer = null;
    return function (...args) {
        clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), delay);
    };
}

// ==================================================================================
// GLOBAL STATE
// ==================================================================================
const GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbzPyBY_Z57uMdX_fQzDP4sHgsGWswk9Gn0xqU59yOFeKsA-_MFPdOEEmKAabqFJfKtI/exec"; // Replaced with actual URL

let previousReportData = null;
let lastPaneContent = '';
let paneObserverInterval = null;
let currentAnalysisData = {}; // Stores the latest analyzed data for the approved list
let isSubmitting = false;

// Override native dialogs to prevent them from blocking the script.
window.alert = function () { console.log("🤖 Alert popup was automatically suppressed."); };
window.confirm = function () { console.log("🤖 Confirm popup was automatically accepted."); return true; };
window.prompt = function () { console.log("🤖 Prompt popup was automatically dismissed."); return null; };


// ==================================================================================
// TEST REFERENCE DATA
// ==================================================================================
const testCount = {
    "CARDIAC PROFILE": 2, "RENAL FUNCTION TEST (RFT)": 3, "Liver Function Test": 8,
    "Urine Protein Creatinine Ratio": 3, "Free T3, T4 & TSH": 3, "Electrolytes": 4,
    "FERTILITY HORMONES": 3, "Serum Bilirubin - Total, Direct": 2, "PANCREAS PROFILE": 2,
    "Lipid Profile": 6
};

const testRanges = {
    "PLEURAL FLUID ADA": { max: 40 },
    "PLEURAL FLUID LDH": { min: 80, max: 160 },
    "CSF ADA": { min: 0, max: 2.5 },
    "ASCITIC FLUID ADA": { max: 40 },
    "ASCITIC FLUID LDH": { min: 80, max: 160 },
    "Fluid Cholesterol": { display: "transudate : 20 - 35 mg/dl, exudate : 50 - 95 mg/dl" },
    "Fluid HDL": { display: "-" },
    "Fluid Triglycerides": { display: "<100 mg/dL" },
    "Pleural Fluid Glucose": { min: 70, max: 100 },
    "Pleural Fluid Protein": { display: "transudate : <2.5 g/dl, exudate : >3.5 g/dl" },
    "Pleural Fluid Albumin": { display: "transudate : <2 g/dl, exudate : >3 g/dl" },
    "Ascitic Fluid Glucose": { min: 70, max: 100 },
    "Ascitic Fluid Protein": { max: 2.5 },
    "Ascitic Fluid Amylase": { min: 0, max: 100 },
    "Ascitic Fluid Lipase": { min: 0, max: 160 },
    "Ascitic Fluid Albumin": { max: 1 },
    "CSF Glucose": {
        criticallyMin: 40, min: 40, max: 70, criticallyMax: 200,
        ranges: [
            { label: "0-1 years", min: 60, max: 80 },
            { label: "1-100 years", min: 40, max: 70 }
        ]
    },
    "CSF Protein": {
        min: 15, max: 40, criticallyMax: 188,
        ranges: [
            { label: "0-0.08 years", min: 15, max: 130 },
            { label: "0-0.08 years", min: 40, max: 120 },
            { label: "0-0.08 years", min: 20, max: 80 },
            { label: "0.08-100 years", min: 15, max: 45 }
        ]
    },
    "CSF LDH": { min: 0, max: 23.5 },
    "Synovial Fluid Glucose": { max: 10 },
    "Synovial Fluid Protein": { min: 1, max: 2 },
    "Peritoneal Drain Fluid Amylase": { min: 0, max: 100 },
    "Peritoneal Drain Fluid Lipase": { min: 0, max: 160 },
    "URINE PROTEIN": { max: 150, criticallyMax: 300 },
    "URINE CREATININE": {
        criticallyMin: 5, min: 20, max: 320, criticallyMax: 500,
        ranges: [
            { label: "Male", min: 20, max: 320 },
            { label: "Female", min: 20, max: 275 }
        ]
    },
    "BHCG - Beta Human Chorionic Gonadrotropin": { criticallyMin: 0, min: 0.1, max: 25, criticallyMax: 50000 },
    "HOMOCYSTEINE": {
        min: 6.6, max: 14.8,
        ranges: [
            { label: "Male", min: 6.6, max: 14.8 },
            { label: "Female", min: 4.7, max: 12.6 }
        ]
    },
    "URINE SPOT URIC ACID": {
        min: 9, max: 63,
        ranges: [
            { label: "Male, 0-40 years", min: 9, max: 63 },
            { label: "Male, 40-100 years", min: 6, max: 114 },
            { label: "Female, 0-40 years", min: 6, max: 71 },
            { label: "Female, 40-100 years", min: 4, max: 93 }
        ]
    },
    "URINE SPOT CREATININE": {
        min: 24, max: 392,
        ranges: [
            { label: "Male", min: 20, max: 320 },
            { label: "Female", min: 20, max: 275 }
        ]
    },
    "URINE SPOT UREA": {
        min: 145, max: 1542,
        ranges: [
            { label: "Male", min: 145, max: 1542 },
            { label: "Female", min: 132, max: 1629 }
        ]
    },
    "URINE SPOT CALCIUM": {
        min: 0.9, max: 37.9,
        ranges: [
            { label: "Male", min: 0.9, max: 37.9 },
            { label: "Female", min: 0.5, max: 35.7 }
        ]
    },
    "CPK TOTAL": {
        max: 100, criticallyMax: 1000,
        ranges: [
            { label: "Male", min: 55, max: 170 },
            { label: "Female", min: 30, max: 135 }
        ]
    },
    "LITHIUM": { min: 0.6, max: 1.2, criticallyMax: 1.5 },
    "TOTAL TESTOSTERONE": {
        min: 132, max: 813,
        ranges: [
            { label: "Male, 20-49 years", min: 132, max: 813 },
            { label: "Male, 50-100 years", min: 71.8, max: 623 },
            { label: "Female", min: 5.71, max: 77 }
        ]
    },
    "FASTING INSULIN": {
        min: 2.4, max: 21.8,
        ranges: [
            { label: "0-0.08 years", min: 3, max: 20 },
            { label: "11-19 years", min: 2.1, max: 19.5 },
            { label: "20-100 years", min: 6, max: 26 }
        ]
    },
    "C-PEPTIDE": { min: 0.727, max: 1.89 },
    "Cortisol (Morning)": { min: 5, max: 23 },
    "AFP": { max: 7.51 },
    "Cortisol (Evening)": { criticallyMin: 0.6, min: 1.7, max: 14.1, criticallyMax: 18 },
    "Alkaline Phosphatase": {
        min: 60, max: 125, criticallyMax: 500,
        ranges: [
            { label: "0-14 years", min: 90, max: 438 }
        ]
    },
    "Total PSA": {
        min: 0, max: 2.5,
        ranges: [
            { label: "0-49.99 years", max: 2.5 },
            { label: "50-59.99 years", max: 3.5 },
            { label: "60-69.99 years", max: 4.5 },
            { label: "70-79.99 years", max: 6.5 },
            { label: "80-100 years", max: 6.5 }
        ]
    },
    "FBS - Fasting Blood Sugar": {
        criticallyMin: 40, max: 100, criticallyMax: 500,
        ranges: [
            { label: "0-0.003 years", min: 40, max: 60 },
            { label: "0.003-1 years", min: 50, max: 80 },
            { label: "1-100 years", min: 70, max: 100 }
        ],
        criticalRanges: [
            { label: "18-100 years", criticallyMin: 40, criticallyMax: 500 },
            { label: "0.08-18 years", criticallyMin: 46, criticallyMax: 445 },
            { label: "0-0.08 years", criticallyMin: 30, criticallyMax: 325 }
        ]
    },
    "PPBS - Post Prandial Blood Sugar": {
        criticallyMin: 40, min: 70, max: 140, criticallyMax: 500,
        criticalRanges: [
            { label: "18-100 years", criticallyMin: 40, criticallyMax: 500 },
            { label: "0.08-18 years", criticallyMin: 46, criticallyMax: 445 },
            { label: "0-0.08 years", criticallyMin: 30, criticallyMax: 325 }
        ]
    },
    "RBS - Random Blood Sugar": {
        criticallyMin: 40, min: 80, max: 140, criticallyMax: 500,
        criticalRanges: [
            { label: "18-100 years", criticallyMin: 40, criticallyMax: 500 },
            { label: "0.08-18 years", criticallyMin: 46, criticallyMax: 445 },
            { label: "0-0.08 years", criticallyMin: 30, criticallyMax: 325 }
        ]
    },
    "Glyco Hb (HBA1C)": { max: 5.6, criticallyMax: 9 },
    "Direct Bilirubin": {
        criticallyMin: 0, min: 0.11, max: 0.71, criticallyMax: 3,
        ranges: [
            { label: "0-0.04 years", min: 0.33, max: 0.71 },
            { label: "0.04-100 years", min: 0.11, max: 0.42 }
        ]
    },
    "Total Protein": {
        criticallyMin: 3.4, min: 6.5, max: 8, criticallyMax: 9.5,
        ranges: [
            { label: "0-0.08 years", min: 3.6, max: 6 }
        ]
    },
    "AST": {
        min: 14, max: 36, criticallyMax: 1000,
        ranges: [
            { label: "0-0.04 years", min: 23, max: 186 },
            { label: "15-18 years", min: 23, max: 83 }
        ]
    },
    "ALTV": { min: 5, max: 50, criticallyMax: 1000 },
    "ALKP": {
        min: 38, max: 126, criticallyMax: 500,
        ranges: [
            { label: "0-14 years", min: 90, max: 438 }
        ]
    },
    "Albumin": {
        criticallyMin: 1.7, min: 3.5, max: 5, criticallyMax: 6.8,
        ranges: [
            { label: "0-14 years", min: 3, max: 4.5 }
        ]
    },
    "Gamma-glutamy Transferase (GGT)": {
        min: 10, max: 65,
        ranges: [
            { label: "0-0.04 years", min: 23, max: 210 },
            { label: "0.04-1 years", min: 8, max: 127 },
            { label: "1-14 years", min: 6, max: 26 },
            { label: "Male, 14-100 years", min: 10, max: 65 },
            { label: "Female, 14-100 years", min: 10, max: 58 }
        ]
    },
    "Total Bilirubin": {
        min: 0.1, max: 1.2, criticallyMax: 5,
        ranges: [
            { label: "0-0.08 years", min: 1, max: 12 }
        ],
        criticalRanges: [
            { label: "0-0.08 years", criticallyMax: 15 },
            { label: "0.08-100 years", criticallyMax: 5 }
        ]
    },
    "Urea": {
        min: 8, max: 43, criticallyMax: 214,
        ranges: [
            { label: "0-0.04 years", min: 3, max: 23 },
            { label: "0.04-1 years", min: 3, max: 17 },
            { label: "1-100 years", min: 17, max: 43 }
        ]
    },
    "Creatinine": {
        min: 0.71, max: 1.16, criticallyMax: 5,
        ranges: [
            { label: "Male, 14-100 years", min: 0.6, max: 1.2 },
            { label: "Female, 14-100 years", min: 0.5, max: 1.1 },
            { label: "0-14 years", min: 0.3, max: 0.7 }
        ],
        criticalRanges: [
            { label: "18-100 years", criticallyMax: 5 },
            { label: "0-18 years", criticallyMax: 3.8 }
        ]
    },
    "Uric acid": {
        min: 3.7, max: 7.7, criticallyMax: 13,
        ranges: [
            { label: "0-0.04 years", min: 2.8, max: 12.7 }
        ],
        criticalRanges: [
            { label: "18-100 years", criticallyMax: 13 },
            { label: "0-18 years", criticallyMax: 12 }
        ]
    },
    "Serum Sodium": {
        criticallyMin: 120, min: 135, max: 145, criticallyMax: 160,
        ranges: [
            { label: "0-0.08 years", min: 116, max: 145 }
        ]
    },
    "Serum Potassium": {
        criticallyMin: 2.8, min: 3.5, max: 5.5, criticallyMax: 6.2,
        ranges: [
            { label: "0-0.08 years", min: 3.9, max: 5.9 }
        ],
        criticalRanges: [
            { label: "0-0.08 years", criticallyMin: 2.8, criticallyMax: 7.8 }
        ]
    },
    "Serum Chloride": {
        criticallyMin: 80, min: 98, max: 107, criticallyMax: 120,
        ranges: [
            { label: "0-2 years", min: 102, max: 111 }
        ]
    },
    "LDH - Lactate Dehydrogenase": { min: 120, max: 246 },
    "Serum Bi-carbonate": { criticallyMin: 15, min: 22, max: 26, criticallyMax: 35 },
    "(F-T3) FREE TRIIODOTHYRONINE": { min: 2.77, max: 5.27 },
    "(F-T4) FREE THYROXINE": { min: 0.8, max: 1.8, criticallyMax: 3.5 },
    "(TSH)THYROID STIMULATING": {
        criticallyMin: 0.2, min: 0.46, max: 4.68, criticallyMax: 20,
        ranges: [
            { label: "0-0.01 years", min: 2.3, max: 13.2 },
            { label: "0-0.08 years", min: 0.7, max: 27 }
        ]
    },
    "TSH - Thyroid Stimulating Hormone": {
        min: 0.4, max: 4.8,
        ranges: [
            { label: "0-0.01 years", min: 2.3, max: 13.2 },
            { label: "0-0.08 years", min: 0.7, max: 27 }
        ]
    },
    "Cholesterol (Total)": {
        max: 200, criticallyMax: 500,
        ranges: [
            { label: "18-100 years", max: 200 },
            { label: "0-18 years", max: 170 }
        ]
    },
    "SGOT - Serum Glutamic Oxaloacetic Transaminase": {
        min: 18, max: 40, criticallyMax: 1000,
        ranges: [
            { label: "0-0.04 years", min: 23, max: 186 },
            { label: "15-18 years", min: 23, max: 83 }
        ]
    },
    "Serum Cholesterol": {
        max: 200, criticallyMax: 500,
        ranges: [
            { label: "18-100 years", max: 200 },
            { label: "0-18 years", max: 170 }
        ]
    },
    "URINE SPOT POTASSIUM": {
        min: 10, max: 30,
        ranges: [
            { label: "Male, 0-39.99 years", min: 11, max: 80 },
            { label: "Male, 40-100 years", min: 17, max: 99 },
            { label: "Female, 0-39.99 years", min: 17, max: 145 },
            { label: "Female, 40-100 years", min: 22, max: 164 }
        ]
    },
    "URINE SPOT SODIUM": {
        min: 20, max: 200,
        ranges: [
            { label: "Male, 0-39.99 years", min: 25, max: 301 },
            { label: "Male, 40-100 years", min: 18, max: 214 },
            { label: "Female, 0-39.99 years", min: 15, max: 267 },
            { label: "Female, 40-100 years", min: 15, max: 237 }
        ]
    },
    "HDL Cholesterol (Direct)": {
        min: 40, max: 59,
        ranges: [
            { label: "Male", min: 45 },
            { label: "Female", min: 55 }
        ]
    },
    "LDL Cholesterol (Direct)": {
        max: 100, criticallyMax: 189,
        ranges: [
            { label: "18-100 years", max: 130 },
            { label: "0-18 years", max: 110 }
        ]
    },
    "Triglycerides": {
        max: 150, criticallyMax: 500,
        ranges: [
            { label: "18-100 years", max: 150 },
            { label: "0-18 years", max: 100 }
        ]
    },
    "SERUM - VLDL": { min: 7, max: 30 },
    "Total Cholesterol /HDL Ratio": { criticallyMin: 1, min: 2, max: 6, criticallyMax: 12 },
    "TROP-I": { min: 0.034, max: 0.12, criticallyMax: 0.2 }, // site reference: < 0.04 (99th percentile cutoff), no lower limit
    "CKMB": { max: 3.38 },
    "Serum Calcium": {
        criticallyMin: 6.6, min: 9, max: 10.5, criticallyMax: 14,
        ranges: [
            { label: "0-0.08 years", min: 7.6, max: 10.4 },
            { label: "0.08-1 years", min: 8.5, max: 11 }
        ],
        criticalRanges: [
            { label: "18-100 years", criticallyMin: 6.6, criticallyMax: 14 },
            { label: "0-18 years", criticallyMin: 6.5, criticallyMax: 12.7 }
        ]
    },
    "Serum Phosphorous": {
        criticallyMin: 1, min: 2.8, max: 5, criticallyMax: 9,
        ranges: [
            { label: "18-100 years", min: 3, max: 4.5 },
            { label: "0-0.08 years", min: 4.3, max: 9.3 },
            { label: "0.08-18 years", min: 4.5, max: 6.5 }
        ]
    },
    "CEA": { max: 3 },
    "CA 125": { max: 35 },
    "CA 19-9": { max: 37 },
    "Serum Magnesium": {
        criticallyMin: 1, min: 2, max: 3, criticallyMax: 4.7,
        ranges: [
            { label: "0-0.01 years", min: 1.5, max: 2.2 },
            { label: "0.42-6 years", min: 1.7, max: 2.3 },
            { label: "6-12 years", min: 1.7, max: 2.1 },
            { label: "12-100 years", min: 1.6, max: 2.3 }
        ]
    },
    "VITAMIN D": { min: 30, max: 100 },
    "VITAMIN B12": { min: 239, max: 931 },
    "Amylase": {
        max: 100, criticallyMax: 200,
        ranges: [
            { label: "0-1 years", min: 3, max: 50 },
            { label: "1-19 years", min: 25, max: 101 },
            { label: "19-100 years", min: null, max: 100 }
        ]
    },
    "CK - Creatinine Kinase": {
        min: 30, max: 170, criticallyMax: 500,
        ranges: [
            { label: "Male", min: 55, max: 170 },
            { label: "Female", min: 30, max: 135 }
        ]
    },
    "Creatine Kinase": {
        min: 30, max: 174, criticallyMax: 500,
        ranges: [
            { label: "Male", min: 38, max: 174 },
            { label: "Female", min: 30, max: 135 }
        ]
    },
    "iPTH": { min: 6, max: 40 },
    "Serum Iron": {
        min: 37, max: 170,
        ranges: [
            { label: "0-14 years", min: 16, max: 128 },
            { label: "Female, 14-100 years", min: 60, max: 160 },
            { label: "Male, 14-100 years", min: 80, max: 180 }
        ]
    },
    "Lipase": { min: 23, max: 300, criticallyMax: 700 },
    "Ammonia": {
        max: 50, criticallyMax: 187,
        ranges: [
            { label: "18-100 years", min: 10, max: 80 },
            { label: "0.08-18 years", min: 40, max: 80 },
            { label: "0-0.08 years", min: 90, max: 150 }
        ],
        criticalRanges: [
            { label: "0-0.08 years", criticallyMax: 340 },
            { label: "0.08-100 years", criticallyMax: 150 }
        ]
    },
    "LH": {
        min: 1.5, max: 9.5,
        ranges: [
            { label: "Female", min: 0.83, max: 96.9 },
            { label: "Female, 50-100 years", min: 13.1, max: 86.5 },
            { label: "Male", min: 1.5, max: 9.5 }
        ]
    },
    "SGPT - Serum Glutamic Pyruvic Transaminase": { min: 11, max: 50, criticallyMax: 1000 },
    "FSH": {
        min: 1.55, max: 9.74,
        ranges: [
            { label: "Female, 50-100 years", min: 21.5, max: 131 },
            { label: "Female", min: 1.38, max: 23.4 },
            { label: "Male", min: 1.55, max: 9.74 }
        ]
    },
    "Prolactin": {
        min: 3, max: 18.6,
        ranges: [
            { label: "Female", min: 3, max: 18.6 },
            { label: "Female, 50-100 years", min: 1.5, max: 18.5 },
            { label: "Male", min: 3.7, max: 17.9 }
        ]
    },
    "Bilirubin Total": {
        min: 0.2, max: 1.3, criticallyMax: 5,
        ranges: [
            { label: "0-0.08 years", min: 1, max: 12 }
        ],
        criticalRanges: [
            { label: "0-0.08 years", criticallyMax: 15 },
            { label: "0.08-100 years", criticallyMax: 5 }
        ]
    },
    "Bilirubin Direct": {
        criticallyMin: 0, min: 0.11, max: 0.71, criticallyMax: 3,
        ranges: [
            { label: "0-0.04 years", min: 0.33, max: 0.71 },
            { label: "0.04-100 years", min: 0.11, max: 0.42 }
        ]
    },
    "Serum Ferritin": {
        min: 17.9, max: 464,
        ranges: [
            { label: "Male", min: 17.9, max: 464 },
            { label: "Female, 0-49.99 years", min: 6.24, max: 137 },
            { label: "Female, 50-100 years", min: 11.1, max: 264 }
        ]
    },
    "FOLIC ACID": { min: 2.76 },
    "URINE OSMOLALITY": { min: 50, max: 1200 },
    "SERUM OSMOLALITY": { criticallyMin: 250, min: 275, max: 295, criticallyMax: 310 },
    "Total Iron Binding Capacity (TIBC)": {
        min: 261, max: 462,
        ranges: [
            { label: "Male", min: 261, max: 462 },
            { label: "Female", min: 265, max: 497 }
        ]
    },
    "NT PRO BNP": {
        criticallyMax: 450,
        ranges: [
            { label: "0-49.99 years", max: 450 },
            { label: "50-74.99 years", max: 900 },
            { label: "75-100 years", max: 1800 }
        ],
        criticalRanges: [
            { label: "0-49.99 years", criticallyMax: 450 },
            { label: "50-74.99 years", criticallyMax: 900 },
            { label: "75-100 years", criticallyMax: 1800 }
        ]
    },
    "URINE PROTEIN CREATININE RATIO": { max: 0.15 },
    "Transferrin": {
        min: 200, max: 360,
        ranges: [
            { label: "0-1 years", min: 104, max: 324 },
            { label: "1-14 years", min: 220, max: 337 }
        ]
    },
    "Serum Albumin": {
        min: 3.5, max: 5, criticallyMin: 1.7, criticallyMax: 6.8,
        ranges: [
            { label: "0-14 years", min: 3, max: 4.5 }
        ]
    },
    "ONESTEP OGTT 75GMS": {
        max: 92,
        criticalRanges: [
            { label: "18-100 years", criticallyMin: 40, criticallyMax: 500 },
            { label: "0.08-18 years", criticallyMin: 46, criticallyMax: 445 },
            { label: "0-0.08 years", criticallyMin: 30, criticallyMax: 325 }
        ]
    },
    "GLUCOSE CHALLENGE TEST": {
        criticallyMin: 40, max: 140, criticallyMax: 500,
        criticalRanges: [
            { label: "18-100 years", criticallyMin: 40, criticallyMax: 500 },
            { label: "0.08-18 years", criticallyMin: 46, criticallyMax: 445 },
            { label: "0-0.08 years", criticallyMin: 30, criticallyMax: 325 }
        ]
    },
    "OGTT - Fasting": {
        criticallyMin: 40, max: 92, criticallyMax: 500,
        criticalRanges: [
            { label: "18-100 years", criticallyMin: 40, criticallyMax: 500 },
            { label: "0.08-18 years", criticallyMin: 46, criticallyMax: 445 },
            { label: "0-0.08 years", criticallyMin: 30, criticallyMax: 325 }
        ]
    },
    "OGTT - 1hr": {
        criticallyMin: 40, min: 70, max: 180, criticallyMax: 500,
        criticalRanges: [
            { label: "18-100 years", criticallyMin: 40, criticallyMax: 500 },
            { label: "0.08-18 years", criticallyMin: 46, criticallyMax: 445 },
            { label: "0-0.08 years", criticallyMin: 30, criticallyMax: 325 }
        ]
    },
    "OGTT - 3hrs": {
        criticallyMin: 40, min: 70, max: 140, criticallyMax: 500,
        criticalRanges: [
            { label: "18-100 years", criticallyMin: 40, criticallyMax: 500 },
            { label: "0.08-18 years", criticallyMin: 46, criticallyMax: 445 },
            { label: "0-0.08 years", criticallyMin: 30, criticallyMax: 325 }
        ]
    },
    "B - Human Chorionic Gonadotropin": { criticallyMin: 0, min: 0.1, max: 25, criticallyMax: 5000 },
    "24 Hrs Urine protein": { min: 28, max: 141 },
    "TOTAL T3": { min: 0.6, max: 1.8 },
    "TOTAL T4": { min: 45, max: 126 },
    "ANTI-TPO": { max: 35 },
    "ANTI-TG": { max: 114 },
    "ANTI-TSH RECEPTOR ANTIBODY": { max: 1.71 },
    "FREE TESTOSTERONE": {
        min: 0.1, max: 32.2,
        ranges: [
            { label: "Male, 20-39.99 years", min: 9.1, max: 32.2 },
            { label: "Male, 40-59.99 years", min: 5.7, max: 30.7 },
            { label: "Female, 20-39.99 years", min: 0.1, max: 6.3 },
            { label: "Female, 40-59.99 years", min: 0.2, max: 4.1 }
        ]
    },
    "PROGESTERONE": {
        min: 0.17, max: 25.66,
        ranges: [
            { label: "Male", min: 0.3, max: 1.3 },
            { label: "Female, 50-100 years", min: null, max: 0.6 },
            { label: "Female", min: 0.17, max: 25.66 }
        ]
    },
    "ESTRADIOL": {
        max: 502,
        ranges: [
            { label: "Male", min: null, max: 56 },
            { label: "Female, 50-100 years", min: null, max: 80 },
            { label: "Female", min: null, max: 502 }
        ]
    },
    "UNCONJUGATED ESTRIOL": { min: 4.47, max: 26.65, manualReview: "range depends on gestational age" },
    "PLGF": { min: 20, max: 700, manualReview: "range depends on gestational age" },
    "GROWTH HORMONE": {
        max: 10,
        ranges: [
            { label: "18-100 years", max: 10 },
            { label: "0-18 years", max: 20 }
        ]
    },
    "ALDOSTERONE": {
        min: 3.1, max: 35.4,
        ranges: [
            { label: "18-100 years", min: 3.1, max: 35.4 },
            { label: "15-18 years", min: 3, max: 32 },
            { label: "10-12 years", min: null, max: 15 },
            { label: "1-6 years", min: null, max: 36 }
        ]
    },
    "ERYTHROPOIETIN": { min: 3.22, max: 31.9 },
    "AMH": {
        min: 0.5, max: 11.5,
        ranges: [
            { label: "Male, 0-11 years", min: 38, max: 290 },
            { label: "Male, 11-20 years", min: 2, max: 100 },
            { label: "Male, 20-100 years", min: 0.6, max: 19.5 },
            { label: "Female, 0-11 years", min: null, max: 10.5 },
            { label: "Female, 11-20 years", min: 0.9, max: 12 },
            { label: "Female, 20-30 years", min: 0.5, max: 11.5 },
            { label: "Female, 30-40 years", min: 0.2, max: 11 },
            { label: "Female, 40-50 years", min: null, max: 4 },
            { label: "Female, 50-100 years", min: null, max: 0.4 }
        ]
    },
    "INHIBIN A": {
        max: 112.47,
        ranges: [
            { label: "Male", min: null, max: 2.12 },
            { label: "Female, 50-100 years", min: null, max: 2.34 },
            { label: "Female", min: 1.61, max: 112.47 }
        ]
    },
    "INHIBIN B": {
        min: 100, max: 325,
        ranges: [
            { label: "Male, 12-65 years", min: 20.25, max: 272.14 },
            { label: "Female, 0-10.99 years", min: null, max: 48.33 },
            { label: "Female, 11-49.99 years", min: 12.35, max: 100.63 },
            { label: "Female, 50-100 years", min: null, max: 18.27 }
        ]
    },
    "CRP": { max: 10 },
    "ADA": { min: 10, max: 30 },
    "LACTATE": { max: 22, criticallyMax: 45 },
    "VMA": { max: 68.6 },
    "METANEPHRINES": { max: 5.5 },
    "BILE ACIDS": { min: 2, max: 10 },
    "SERUM COPPER": {
        min: 70, max: 155,
        ranges: [
            { label: "Male", min: 70, max: 150 },
            { label: "Female", min: 80, max: 155 }
        ]
    },
    "URINE MICROALBUMIN": { max: 30 },
    "24 HRS URINE CREATININE": {
        min: 500, max: 2000,
        ranges: [
            { label: "Male", min: 800, max: 2000 },
            { label: "Female", min: 600, max: 1800 }
        ]
    },
    "24 HRS URINE SODIUM": { min: 40, max: 220 },
    "24 HRS URINE POTASSIUM": { min: 25, max: 125 },
    "URINE PHOSPHORUS": {
        min: 5, max: 189,
        ranges: [
            { label: "Male", min: 5, max: 189 },
            { label: "Female", min: 7, max: 148 }
        ]
    },
    "Urine Spot Chloride": { min: 27, max: 371 },
    "Urine Calcium (24 hrs)": { min: 100, max: 300 },
    "Urine Uric Acid (24 hrs)": { min: 250, max: 750 },
    "Urine Phosphorus (24 hrs)": { min: 400, max: 1300 },
    "Urobilinogen": { min: 0.2, max: 1 },
    "CSF Albumin": { min: 17.7, max: 25.1 },
    "CSF Lactate": { criticallyMax: 30.6 },
    "Pericardial Fluid LDH": { max: 300 },
    "Body Fluid (generic) Cholesterol": { max: 50 },
    "Body Fluid (generic) Triglycerides": { max: 100 },
    "Body Fluid (generic) Urea": { min: 10, max: 30 },
    "Body Fluid (generic) Creatinine": { min: 0.4, max: 1.2 },
    "CSF Sodium": { min: 135, max: 150 },
    "CSF Potassium": { min: 2.6, max: 3 },
    "CSF Chloride": { min: 115, max: 130 },
    "Pleural & Ascitic Fluid Sodium": { min: 135, max: 150 },
    "Pleural & Ascitic Fluid Potassium": { min: 3, max: 5 },
    "Pleural & Ascitic Fluid Chloride": { min: 95, max: 110 },
    "Glucose Tolerance Test (Modified) (3 Samples)": { criticallyMin: 40, max: 92, criticallyMax: 500 },
    "Glucose Tolerance Test (Regular) (5 Samples)": { criticallyMin: 40, max: 92, criticallyMax: 500 },
    "Haptpglobin": { min: 30, max: 200 },
    "Serum Alcohol Test": { max: 10, criticallyMax: 30 },
    "Acid Phosphatase": { min: 1.5, max: 4.5 },
    "Creatinine Clearance": { min: 90 },
    "Lipoprotein a": { max: 30, criticallyMax: 50 },
    "OST - ACE-Angiotensin Converting Enzyme": { max: 100 },
    "OST - Protein S": { max: 50 },
    "Serum adrenal corticotropic hormone ( ACTH )": { max: 120 }
};

// Snapshot of the lab-approved ranges (the Object.assign below adds vHealth-specific names and must not override them)
const authoritativeRanges = Object.assign({}, testRanges);





// === INJECTED CUSTOM RANGES ===
if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(['miasCustomRanges'], function (result) {
        if (result.miasCustomRanges) {
            for (const [key, rules] of Object.entries(result.miasCustomRanges)) {
                if (!testRanges[key]) testRanges[key] = [];
                testRanges[key] = testRanges[key].concat(rules);
            }
            console.log("📥 [MIAS] Loaded custom ranges from storage:", result.miasCustomRanges);
        }
    });
}

// === INJECTED DEMOGRAPHIC RULES ===
Object.assign(testRanges, { "Triple Marker pregnancy (Pre-Beta HCG , AFP,Estradiol)": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.0, "max": 100.0 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 31.0, "max": 272.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 7.51 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 3000.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 10000.0, "max": 80000.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 7.0, "max": 14.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 15.0, "max": 26.0 }], "Stone analysis ( Biochemistry)": [{ "display": "" }], "Body Fluids Analysis ( Biochemistry )": [{ "gender": "Any", "minAgeDays": 600, "maxAgeDays": 300, "min": 0.0, "max": 2.5 }], "OST Serum total bile acid (TBA)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.0, "max": 10.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 4.7, "max": 20.2 }], "Anti TSH Receptor Antibody": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 1.71 }], "Anti TPO": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 35.0 }], "TRIPLE MARKER (AFP, HCG, ESTRIOL )": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.0, "max": 100.0 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 31.0, "max": 272.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 7.51 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 3000.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 10000.0, "max": 80000.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 7.0, "max": 14.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 15.0, "max": 26.0 }], "Peritoneal Fluid Analysis(biochemistry)": [{ "display": "" }], "Pericardial Fluid Analysis(biochemistry)": [{ "display": "" }], "ABG Analysis": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 4.7, "max": 20.2 }, { "gender": "Any", "minAgeDays": 60, "maxAgeDays": 300, "min": 2.0, "max": 10.0 }], "Body Fluids Analysis(Biochemistry)": [{ "gender": "Any", "minAgeDays": 600, "maxAgeDays": 300, "min": 0.0, "max": 2.5 }], "Urine Potassium 24hs": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 25.0, "max": 125.0 }], "Serum CPK - Total": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 100.0 }], "Random Glucose": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 80.0, "max": 140.0 }], "Urine Sodium 24hrs": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 40.0, "max": 220.0 }], "Body fluid - Lipase": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.0, "max": 160.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.0, "max": 160.0 }], "Serum BNP": [{ "gender": "Any", "minAgeDays": 27375, "maxAgeDays": 18250, "max": 50.0 }], "Cardiac Profile ( CK-MB, Troponin-I Quantification)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.034, "max": 0.12 }], "Pancreatic function tests( Serum Amylase, Serum Lipase)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 23.0, "max": 300.0 }], "Fertility Hormones ( LH, FSH, Prolactin)": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.58, "max": 12.1 }, { "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.7, "max": 17.9 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 1.5, "max": 18.5 }, { "gender": "Male", "minAgeDays": 150, "maxAgeDays": 3930, "min": 21.5, "max": 131.0 }, { "gender": "Any", "minAgeDays": 150, "maxAgeDays": 240, "min": 1.38, "max": 9.58 }], "Serum Testosterone": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.71, "max": 77.0 }, { "gender": "Male", "minAgeDays": 7300, "maxAgeDays": 17885, "min": 20.0, "max": 49.0 }, { "gender": "Male", "minAgeDays": 18250, "maxAgeDays": 0, "min": 71.8, "max": 623.0 }], "Serum Urea ( BUN)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2026.0, "max": 4.0 }], "Acid Phosphatase": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "min": 3.4, "max": 9.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 1.5, "max": 4.5 }], "Glucose Chalenge Test (50gms)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 140.0 }], "Glucose Tolerance Test (Modified) (3 Samples)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 92.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 153.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 155.0 }], "Glucose Tolerance Test (Regular) (5 Samples)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 92.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 153.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 155.0 }], "Spot Potassium": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2026.0, "max": 10.0 }], "Spot Sodium": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 20.0, "max": 200.0 }], "Serum Total Protein": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 3.6, "max": 6.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.3, "max": 8.3 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 6.5, "max": 8.0 }], "Pleural Fluid Analysis(biochemistry)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 2.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 80.0, "max": 160.0 }, { "gender": "Any", "minAgeDays": 2100, "maxAgeDays": 3000, "min": 70.0, "max": 100.0 }], "Synovial Fluid Analysis(biochemistry)": [{ "gender": "Any", "minAgeDays": 30, "maxAgeDays": 300, "min": 1.0, "max": 2.0 }], "Ascitic Fluid Analysis(biochemistry)": [{ "gender": "Any", "minAgeDays": 2100, "maxAgeDays": 3000, "min": 70.0, "max": 100.0 }], "CSF Analysis(biochemistry)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 30, "min": 20.0, "max": 80.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 17.7, "max": 25.1 }, { "gender": "Any", "minAgeDays": 450, "maxAgeDays": 3900, "min": 15.0, "max": 130.0 }, { "gender": "Any", "minAgeDays": 450, "maxAgeDays": 1200, "min": 15.0, "max": 40.0 }, { "gender": "Any", "minAgeDays": 1200, "maxAgeDays": 3600, "min": 40.0, "max": 120.0 }, { "gender": "Any", "minAgeDays": 1200, "maxAgeDays": 2100, "min": 40.0, "max": 70.0 }, { "gender": "Any", "minAgeDays": 1800, "maxAgeDays": 2400, "min": 60.0, "max": 80.0 }], "24 HRS URINE POTTASIUM": [{ "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 25.0, "max": 125.0 }], "Urine Spot Chloride": [{ "gender": "Female", "minAgeDays": 660, "maxAgeDays": 2850, "min": 22.0, "max": 95.0 }, { "gender": "Female", "minAgeDays": 720, "maxAgeDays": 7650, "min": 24.0, "max": 255.0 }, { "gender": "Male", "minAgeDays": 810, "maxAgeDays": 11130, "min": 27.0, "max": 371.0 }, { "gender": "Male", "minAgeDays": 900, "maxAgeDays": 7800, "min": 30.0, "max": 260.0 }], "Urine Spot Calcium": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.9, "max": 37.9 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.5, "max": 35.7 }], "Urine Spot Uric Acid": [{ "gender": "Female", "minAgeDays": 120, "maxAgeDays": 2790, "min": 4.0, "max": 93.0 }, { "gender": "Male", "minAgeDays": 180, "maxAgeDays": 3420, "min": 6.0, "max": 114.0 }, { "gender": "Female", "minAgeDays": 180, "maxAgeDays": 2130, "min": 6.0, "max": 71.0 }, { "gender": "Male", "minAgeDays": 270, "maxAgeDays": 1890, "min": 9.0, "max": 63.0 }], "Urine Spot Urea": [{ "gender": "Male", "minAgeDays": 4350, "maxAgeDays": 46260, "min": 145.0, "max": 1542.0 }], "24 Hrs Urine Calcium": [{ "gender": "Any", "minAgeDays": 150, "maxAgeDays": 1200, "min": 5.0, "max": 40.0 }], "24 Hrs Urine Uric Acid": [{ "gender": "Any", "minAgeDays": 1260, "maxAgeDays": 12600, "max": 420.0 }, { "gender": "Any", "minAgeDays": 7500, "maxAgeDays": 22500, "min": 250.0, "max": 750.0 }], "24 Hrs Urine Phosphorus": [{ "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 400.0, "max": 1300.0 }], "24Hrs Urine-Sodium": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 40.0, "max": 220.0 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 27.0, "max": 287.0 }], "Serum Magnesium": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 0.0, "max": 14.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 2.0, "max": 3.0 }], "Vitamin - B12": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 239.0, "max": 931.0 }], "Urine for Microalbumin": [{ "gender": "Any", "minAgeDays": 9000, "maxAgeDays": 900, "min": 30.0, "max": 300.0 }], "SERUM OSMOLALITY": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 275.0, "max": 295.0 }], "URINE OSMOLALITY": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 50.0, "max": 1200.0 }], "Gamma-glutamyl Transferase (GGT)": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 10.0, "max": 65.0 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 10.0, "max": 58.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 0.0, "max": 14.0 }, { "gender": "Any", "minAgeDays": 1, "maxAgeDays": 5, "min": 8.0, "max": 127.0 }, { "gender": "Any", "minAgeDays": 365, "maxAgeDays": 1460, "min": 6.0, "max": 26.0 }], "Post Prandial Glucose": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 70.0, "max": 140.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 141.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0 }], "Serum Calcium": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 0.0, "max": 1.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 9.0, "max": 10.5 }], "Serum TSH": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 0.7, "max": 27.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 4, "min": 0.0, "max": 4.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 0.4, "max": 4.8 }], "Serum Phosphorus": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.8, "max": 4.7 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "min": 4.4, "max": 5.9 }, { "gender": "Female", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 2.9, "max": 5.0 }], "24 Hrs Urine Creatinine": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 500.0, "max": 2000.0 }], "Thyroid Profile (Free T3, Free T4, TSH)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.0, "max": 2.77 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 0.7, "max": 27.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 4, "min": 0.0, "max": 4.0 }, { "gender": "Any", "minAgeDays": 180, "maxAgeDays": 240, "min": 4.0, "max": 0.46 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 0.4, "max": 4.8 }], "Total Bilirubin": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 5110, "min": 0.0, "max": 14.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 0.1, "max": 1.2 }], "Serum SGOT": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 0.0, "max": 14.0 }, { "gender": "Any", "minAgeDays": 5475, "maxAgeDays": 6570, "min": 15.0, "max": 18.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 18.0, "max": 40.0 }], "Serum Albumin": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 3.0, "max": 4.5 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 3.5, "max": 5.0 }], "Spot Urine Protein Creatine Ratio": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 0.15 }], "Serum Lipid Profile": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 170.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 170.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 239.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "max": 100.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 150.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 499.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "min": 110.0, "max": 129.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "max": 200.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "max": 150.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 40.0, "max": 45.0 }], "Serum Alkaline Phosphatase": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 90.0, "max": 438.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 60.0, "max": 125.0 }], "Magnesium": [{ "gender": "Any", "minAgeDays": 4380, "maxAgeDays": 4, "min": 2.0, "max": 4.0 }], "Serum SGPT": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.0, "max": 50.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 11.0, "max": 50.0 }], "Serum Liver Function Test": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 10.0, "max": 65.0 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 365, "min": 10.0, "max": 58.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 90.0, "max": 438.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 11.0, "max": 50.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 18.0, "max": 40.0 }, { "gender": "Any", "minAgeDays": 1, "maxAgeDays": 5, "min": 78.0, "max": 12.0 }, { "gender": "Any", "minAgeDays": 365, "maxAgeDays": 1460, "min": 6.0, "max": 26.0 }, { "gender": "Any", "minAgeDays": 5475, "maxAgeDays": 6570, "min": 15.0, "max": 18.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 60.0, "max": 125.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 3.5, "max": 5.0 }], "Pleural Fluid Analysis( Biochemistry)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 40.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 40.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 135.0, "max": 150.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.0, "max": 5.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 95.0, "max": 110.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 200.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0 }], "Serum Beta HCG": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.0, "max": 100.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 3000.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 10000.0, "max": 80000.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 7.0, "max": 14.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 15.0, "max": 26.0 }], "Body Fluid cholesterol": [{ "gender": "Any", "minAgeDays": 150, "maxAgeDays": 1500, "max": 50.0 }], "Serum Electrolytes (Na, K, CI, HCO3)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 116.0, "max": 145.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 3.0, "max": 6.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 730, "min": 0.0, "max": 2.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.0, "max": 22.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 137.0, "max": 145.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 96.0, "max": 108.0 }], "Serum Parathyroid hormone (PTH)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 1940.0, "max": 6.0 }], "Serum Adenosine Deaminase (ADA)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 10.0, "max": 30.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 40.0 }], "ADA (other BODY FLUIDS)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 40.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 40.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 4.0, "max": 10.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 30.0, "max": 40.0 }], "Serum Vitamin D": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 20.0, "max": 30.0 }], "Body Fluid - UREA": [{ "gender": "Any", "minAgeDays": 300, "maxAgeDays": 900, "min": 10.0, "max": 30.0 }], "Glycosylated Haemoglobin - Hb A1c": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 5.6 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.7, "max": 6.4 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 7.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 7.0, "max": 8.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 8.0, "max": 9.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 9.0 }], "Serum Prostate Specific Antigen(PSA)": [{ "gender": "Any", "minAgeDays": 14600, "maxAgeDays": 17885, "min": 0.0, "max": 2.5 }, { "gender": "Any", "minAgeDays": 18250, "maxAgeDays": 21535, "min": 0.0, "max": 3.5 }, { "gender": "Any", "minAgeDays": 21900, "maxAgeDays": 25185, "min": 0.0, "max": 4.5 }, { "gender": "Any", "minAgeDays": 25550, "maxAgeDays": 28835, "min": 0.0, "max": 6.5 }], "Body Fluid - Creatinine": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.4, "max": 1.2 }], "Body Fluid - Electrolytes": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 135.0, "max": 150.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.6, "max": 3.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 115.0, "max": 130.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.0, "max": 5.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 95.0, "max": 110.0 }], "Serum Ferritin": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 17.9, "max": 464.0 }, { "gender": "Female", "minAgeDays": 1825, "maxAgeDays": 18250, "min": 6.5, "max": 147.0 }, { "gender": "Any", "minAgeDays": 18250, "maxAgeDays": 0, "min": 6.0, "max": 362.5 }], "LDH ( Body Fluid)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 200.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 400.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 400.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 300.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 300.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 40.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 40.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "max": 70.0 }], "Serum Carcino Embryonic Antigen (CEA)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 3.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 5.0 }], "Serum CA- 125": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 35.0 }], "Serum CA 19-9 (Breast)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 37.0 }], "Urine Creatinine 24rs": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 500.0, "max": 2000.0 }], "Urine Protein 24hrs": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 28.0, "max": 141.0 }], "Fasting Glucose": [{ "gender": "Any", "minAgeDays": 1, "maxAgeDays": 2400, "min": 50.0, "max": 80.0 }, { "gender": "Any", "minAgeDays": 300, "maxAgeDays": 3000, "max": 100.0 }, { "gender": "Any", "minAgeDays": 1200, "maxAgeDays": 1800, "min": 0.0, "max": 24.0 }, { "gender": "Any", "minAgeDays": 3030, "maxAgeDays": 3750, "min": 101.0, "max": 125.0 }], "Serum Transferrin": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 104.0, "max": 324.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "min": 220.0, "max": 337.0 }, { "gender": "Any", "minAgeDays": 7300, "maxAgeDays": 21900, "min": 200.0, "max": 360.0 }, { "gender": "Any", "minAgeDays": 21900, "maxAgeDays": 0, "min": 160.0, "max": 340.0 }], "Triglycerides (Body fluid )": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 100.0 }], "RFT- ( Urea, creatinine, Uric acid)": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.5, "max": 6.2 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 0.0, "max": 14.0 }, { "gender": "Any", "minAgeDays": 1, "maxAgeDays": 4, "min": 3.0, "max": 23.0 }, { "gender": "Male", "minAgeDays": 30, "maxAgeDays": 180, "min": 0.71, "max": 1.16 }, { "gender": "Any", "minAgeDays": 90, "maxAgeDays": 510, "min": 3.0, "max": 17.0 }, { "gender": "Any", "minAgeDays": 240, "maxAgeDays": 1290, "min": 8.0, "max": 43.0 }, { "gender": "Female", "minAgeDays": 270, "maxAgeDays": 180, "min": 0.56, "max": 0.96 }, { "gender": "Male", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 3.7, "max": 7.7 }], "Ammonia": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 7, "min": 0.0, "max": 7.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 150.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 15.0, "max": 45.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 50.0, "max": 100.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 100.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "max": 50.0 }], "Serum Cortisol": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.0, "max": 23.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 1.7, "max": 14.1 }], "Serum Folic Acid": [{ "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 1.04, "max": 2.79 }], "Serum Homocystine": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 6.6, "max": 14.8 }], "Insulin Level - fasting": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.4, "max": 21.8 }, { "gender": "Any", "minAgeDays": 4015, "maxAgeDays": 6935, "min": 11.0, "max": 19.0 }], "Inhibin B": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "max": 224.0 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "max": 80.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 12.0 }, { "gender": "Male", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 100.0, "max": 325.0 }], "Haptpglobin": [{ "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 30.0, "max": 200.0 }], "Lactate": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 22.0 }], "Lipoprotein a": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 30.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 30.0, "max": 50.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 50.0 }], "Serum Alcohol Test": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 10.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 10.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 30.0 }], "Serum Lactate": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 22.0 }], "Glucose Profile (Fasting + PP)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 141.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0 }, { "gender": "Any", "minAgeDays": 1, "maxAgeDays": 2400, "min": 50.0, "max": 80.0 }, { "gender": "Any", "minAgeDays": 300, "maxAgeDays": 3000, "max": 100.0 }, { "gender": "Any", "minAgeDays": 360, "maxAgeDays": 180, "min": 70.0, "max": 140.0 }, { "gender": "Any", "minAgeDays": 1200, "maxAgeDays": 1800, "min": 0.0, "max": 24.0 }, { "gender": "Any", "minAgeDays": 3030, "maxAgeDays": 3750, "min": 101.0, "max": 125.0 }], "Glucose Tolerance Test (Regular) - 5 Samples": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 92.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 153.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 155.0 }], "Serum Uric Acid": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.7, "max": 7.7 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.5, "max": 6.2 }], "Serum CK-MB": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 5.0 }], "Urine spot sodium": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 20.0, "max": 200.0 }], "Serum Prolactin": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.0, "max": 14.7 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.8, "max": 23.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 95.0, "max": 473.0 }], "Serum LH": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 1.7, "max": 15.0 }, { "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 1.2, "max": 7.8 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 21.9, "max": 56.6 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.6, "max": 16.3 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 14.2, "max": 52.3 }], "Total Protein Serum": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 3.6, "max": 6.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.3, "max": 8.3 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 6.5, "max": 8.0 }], "Serum FSH": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 1.4, "max": 9.9 }, { "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 1.4, "max": 15.4 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.2, "max": 17.2 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 1.1, "max": 9.2 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 19.3, "max": 100.6 }], "Serum Total Cholesterol": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 170.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 170.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 239.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 240.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "max": 200.0 }], "Newborn : 3.0 - 6.0 \nAdults : 3.5\u20135.5": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 3.0, "max": 6.0 }], "Serum Chloride": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 730, "min": 0.0, "max": 2.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 98.0, "max": 107.0 }], "serum Bicarbonate": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 22.0, "max": 26.0 }], "Serum Urea": [{ "gender": "Any", "minAgeDays": 1, "maxAgeDays": 4, "min": 3.0, "max": 23.0 }, { "gender": "Any", "minAgeDays": 90, "maxAgeDays": 510, "min": 3.0, "max": 17.0 }, { "gender": "Any", "minAgeDays": 240, "maxAgeDays": 780, "min": 8.0, "max": 26.0 }], "Serum Creatinine": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 0.0, "max": 14.0 }, { "gender": "Male", "minAgeDays": 30, "maxAgeDays": 180, "min": 0.71, "max": 1.16 }, { "gender": "Female", "minAgeDays": 270, "maxAgeDays": 180, "min": 0.56, "max": 0.96 }], "Serum FT3": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.77, "max": 5.27 }], "Serum FT4": [{ "gender": "Any", "minAgeDays": 180, "maxAgeDays": 240, "min": 0.46, "max": 4.68 }], "Serum Iron Total": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 5110, "min": 0.0, "max": 14.0 }], "Serum Lipase": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 23.0, "max": 300.0 }], "Urine protein creatinine ratio(pcr)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 0.15 }], "ONE STEP OGTT 75 GMS": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 92.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 153.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 155.0 }], "Alpha Foetal Protein (AFP)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 7.51 }], "CA- 125 (Ovary)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 35.0 }], "CA 19-9 (Breast)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 37.0 }], "Carcino Embryonic Antigen (CEA)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 3.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 5.0 }], "Ferritin": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 17.9, "max": 464.0 }, { "gender": "Female", "minAgeDays": 1825, "maxAgeDays": 18250, "min": 6.5, "max": 147.0 }, { "gender": "Any", "minAgeDays": 18250, "maxAgeDays": 0, "min": 6.0, "max": 362.5 }], "FSH": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 1.98, "max": 11.6 }, { "gender": "Male", "minAgeDays": 150, "maxAgeDays": 3930, "min": 21.5, "max": 131.0 }, { "gender": "Any", "minAgeDays": 150, "maxAgeDays": 240, "min": 1.38, "max": 9.58 }], "LH": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.58, "max": 12.1 }], "Prolactin": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.7, "max": 17.9 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.0, "max": 18.6 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 1.5, "max": 18.5 }], "Prostate Specific Antigen(PSA)": [{ "gender": "Any", "minAgeDays": 14600, "maxAgeDays": 17885, "min": 40.0, "max": 49.0 }, { "gender": "Any", "minAgeDays": 18250, "maxAgeDays": 21535, "min": 50.0, "max": 59.0 }, { "gender": "Any", "minAgeDays": 21900, "maxAgeDays": 25185, "min": 60.0, "max": 69.0 }, { "gender": "Any", "minAgeDays": 25550, "maxAgeDays": 28835, "min": 70.0, "max": 79.0 }], "Vitamin D": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 20.0, "max": 30.0 }], "SGOT": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 0.0, "max": 14.0 }, { "gender": "Any", "minAgeDays": 5475, "maxAgeDays": 6570, "min": 15.0, "max": 18.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 18.0, "max": 40.0 }], "SGPT": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 0.0, "max": 1.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 11.0, "max": 50.0 }], "Spot Creatinine": [{ "gender": "Female", "minAgeDays": 600, "maxAgeDays": 9000, "min": 20.0, "max": 300.0 }], "Triglycerides": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "max": 100.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 150.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 499.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "max": 150.0 }], "TSH": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 0.7, "max": 27.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 4, "min": 0.0, "max": 4.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 0.4, "max": 4.8 }], "Urea": [{ "gender": "Any", "minAgeDays": 1, "maxAgeDays": 4, "min": 3.0, "max": 23.0 }, { "gender": "Any", "minAgeDays": 90, "maxAgeDays": 510, "min": 3.0, "max": 17.0 }, { "gender": "Any", "minAgeDays": 240, "maxAgeDays": 1290, "min": 8.0, "max": 43.0 }], "Uric Acid": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.5, "max": 6.2 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 0.0, "max": 14.0 }, { "gender": "Male", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 3.7, "max": 7.7 }], "Albumin": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 3.0, "max": 4.5 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 3.5, "max": 5.0 }], "Potassium": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 3.0, "max": 6.0 }], "Hb A1c (Glycosylated Haemoglobin)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 5.6 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.7, "max": 6.4 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 7.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 7.0, "max": 8.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 8.0, "max": 9.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 9.0 }], "Phosphorus": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 4.3, "max": 9.3 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "min": 4.5, "max": 6.5 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 3.0, "max": 4.5 }], "Serum Amylase": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 31.0, "max": 107.0 }], "Alkaline Phosphatase": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 90.0, "max": 438.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 60.0, "max": 125.0 }], "Bicarbonate": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 22.0, "max": 26.0 }], "Calcium": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 0.0, "max": 1.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 9.0, "max": 10.5 }], "Chloride": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 730, "min": 0.0, "max": 2.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 98.0, "max": 107.0 }], "CK - MB": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 3.38 }], "CPK - Total": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 100.0 }], "Creatinine": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 0.0, "max": 14.0 }, { "gender": "Male", "minAgeDays": 30, "maxAgeDays": 180, "min": 0.71, "max": 1.16 }, { "gender": "Female", "minAgeDays": 270, "maxAgeDays": 180, "min": 0.56, "max": 0.96 }], "Direct Bilirubin": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 0.0, "max": 14.0 }, { "gender": "Any", "minAgeDays": 120, "maxAgeDays": 60, "min": 0.11, "max": 0.42 }], "Glucose (Random)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 70.0, "max": 140.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 141.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0 }], "24Hrs Urine Creatinine": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 500.0, "max": 2000.0 }], "24Hrs Urine protein": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 28.0, "max": 141.0 }], "Glucose (Fasting)": [{ "gender": "Any", "minAgeDays": 1, "maxAgeDays": 2400, "min": 50.0, "max": 80.0 }, { "gender": "Any", "minAgeDays": 300, "maxAgeDays": 3000, "max": 100.0 }, { "gender": "Any", "minAgeDays": 1200, "maxAgeDays": 1800, "min": 0.0, "max": 24.0 }, { "gender": "Any", "minAgeDays": 3030, "maxAgeDays": 3750, "min": 101.0, "max": 125.0 }], "Glucose (Post Prandial)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 70.0, "max": 140.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 141.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0 }], "Serum Triglycerides": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "max": 100.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 150.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 499.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "max": 150.0 }], "Serum HDL": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 40.0, "max": 59.0 }], "Serum LDL": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "min": 110.0, "max": 129.0 }], "Sr Amylase": [{ "gender": "Any", "minAgeDays": 365, "maxAgeDays": 6935, "min": 3.0, "max": 50.0 }], "Total Cholesterol": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 170.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 170.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 239.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 240.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "max": 200.0 }], "LDL": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "min": 110.0, "max": 129.0 }], "VLDL": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.0, "max": 30.0 }], "Fluid Lipase": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.0, "max": 160.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.0, "max": 160.0 }], "Creatinine Clearance": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 90.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 60.0, "max": 89.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 45.0, "max": 59.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 30.0, "max": 44.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 15.0, "max": 29.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 15.0 }], "Fluid Cholesterol": [{ "gender": "Any", "minAgeDays": 150, "maxAgeDays": 1500, "max": 50.0 }], "Fluid Amylase": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.0, "max": 100.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.0, "max": 100.0 }], "Fluid Creatinine": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.4, "max": 1.2 }], "Fluid Electrolytes": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 135.0, "max": 150.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.6, "max": 3.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 115.0, "max": 130.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.0, "max": 5.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 95.0, "max": 110.0 }], "Fluid LDH": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 200.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 400.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 400.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 300.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 300.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 40.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 40.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "max": 70.0 }], "Serum Alpha Foeto Protein (AFP)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 7.51 }], "Serum LDH": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 120.0, "max": 246.0 }], "Sr Iron Total": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 37.0, "max": 170.0 }], "Total Iron Binding Capacity (TIBC)": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 261.0, "max": 462.0 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 265.0, "max": 497.0 }], "Urine Spot Creatinine": [{ "gender": "Female", "minAgeDays": 450, "maxAgeDays": 8340, "min": 15.0, "max": 278.0 }, { "gender": "Female", "minAgeDays": 480, "maxAgeDays": 9810, "min": 16.0, "max": 327.0 }, { "gender": "Male", "minAgeDays": 660, "maxAgeDays": 9840, "min": 22.0, "max": 328.0 }, { "gender": "Male", "minAgeDays": 720, "maxAgeDays": 11760, "min": 24.0, "max": 392.0 }], "Ascitic Fluid Analysis ( Biochemistry)": [{ "gender": "Any", "minAgeDays": 2100, "maxAgeDays": 3000, "min": 70.0, "max": 100.0 }], "Synovial Fluid Analysis (Biochemistry)": [{ "gender": "Any", "minAgeDays": 30, "maxAgeDays": 300, "min": 1.0, "max": 2.0 }], "ONE STEP OGTT - 75 GMS": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 92.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 153.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 155.0 }], "Glucose Tolerance Test (Modified) - 3 Samples": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 92.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 153.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 180.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 155.0 }], "Glucose Challenge Test - 50 gms": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 140.0 }], "Amylase ( Body Fluid )": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.0, "max": 100.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.0, "max": 100.0 }], "Serum Lithium": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.6, "max": 1.2 }], "C Peptide Level - fasting": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.727, "max": 1.89 }], "Serum adrenal corticotropic hormone ( ACTH )": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 10.0, "max": 185.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "max": 120.0 }], "Anti Mullerian Hormone": [{ "gender": "Female", "minAgeDays": 7300, "maxAgeDays": 4015, "min": 38.0, "max": 290.0 }], "TROPONIN I - (QUANTIFICATION)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.034, "max": 0.12 }], "Sr Lipase": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 23.0, "max": 300.0 }], "Serum VLDL": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.0, "max": 30.0 }], "Serum Sodium": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 116.0, "max": 145.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 135.0, "max": 145.0 }], "Serum Direct Bilirubin": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.1, "max": 0.4 }], "Adenosine Deaminase (ADA)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 10.0, "max": 30.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 40.0 }], "ADA (BODY FLUIDS)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 40.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 40.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 4.0, "max": 10.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 30.0, "max": 40.0 }], "LDH": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 120.0, "max": 246.0 }], "Fluid Urea": [{ "gender": "Any", "minAgeDays": 300, "maxAgeDays": 900, "min": 10.0, "max": 30.0 }], "Total Iron Binding Capacity": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 261.0, "max": 462.0 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 265.0, "max": 497.0 }], "ParaThyroid Harmone (PTH)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 13.6, "max": 85.8 }], "Transferrin": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 206.0, "max": 381.0 }], "BNP": [{ "gender": "Any", "minAgeDays": 27375, "maxAgeDays": 18250, "max": 50.0 }], "TROPONIN I (QUANTIFICATION)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 0.034, "max": 0.12 }], "Beta HCG": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 5.0, "max": 100.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 3000.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 10000.0, "max": 80000.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 7.0, "max": 14.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 15.0, "max": 26.0 }], "FT3": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 2.77, "max": 5.27 }], "FT4": [{ "gender": "Any", "minAgeDays": 180, "maxAgeDays": 240, "min": 0.46, "max": 4.68 }], "HDL": [{ "gender": "Female", "minAgeDays": 0, "maxAgeDays": 40000, "min": 40.0, "max": 59.0 }], "Lipid Profile (TLC,HDL,LDL,VLDL,TGL)": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "max": 170.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 170.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 239.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "max": 100.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 150.0, "max": 199.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 200.0, "max": 499.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 6570, "min": 110.0, "max": 129.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "max": 200.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "max": 150.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 40.0, "max": 45.0 }], "Liver Function Test": [{ "gender": "Male", "minAgeDays": 0, "maxAgeDays": 40000, "min": 10.0, "max": 65.0 }, { "gender": "Female", "minAgeDays": 0, "maxAgeDays": 365, "min": 10.0, "max": 58.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 90.0, "max": 438.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 11.0, "max": 50.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 14, "min": 18.0, "max": 40.0 }, { "gender": "Any", "minAgeDays": 1, "maxAgeDays": 5, "min": 78.0, "max": 12.0 }, { "gender": "Any", "minAgeDays": 365, "maxAgeDays": 1460, "min": 6.0, "max": 26.0 }, { "gender": "Any", "minAgeDays": 5475, "maxAgeDays": 6570, "min": 15.0, "max": 18.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 60.0, "max": 125.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 3.5, "max": 5.0 }], "Electrolytes (Na,K,CI,HCO3 )": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 116.0, "max": 145.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 3.0, "max": 6.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 730, "min": 0.0, "max": 2.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.0, "max": 22.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 137.0, "max": 145.0 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 96.0, "max": 108.0 }], "Free T3,Free T4,TSH": [{ "gender": "Any", "minAgeDays": 0, "maxAgeDays": 40000, "min": 3.0, "max": 2.77 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 365, "min": 0.7, "max": 27.0 }, { "gender": "Any", "minAgeDays": 0, "maxAgeDays": 4, "min": 0.0, "max": 4.0 }, { "gender": "Any", "minAgeDays": 180, "maxAgeDays": 240, "min": 4.0, "max": 0.46 }, { "gender": "Any", "minAgeDays": 6570, "maxAgeDays": 40000, "min": 0.4, "max": 4.8 }] });

const textBasedTests = ["VDRL-RPR", "HIV", "HBsAG", "HCV", "R.A factor"];

// ==================================================================================
// PARAMETER IDENTIFICATION (name normalisation, aliases, suggestions)
// Range/critical data sourced from: Normal reference ranges (NABL scope),
// Reference ranges (non-scope) and Critical Alert File SMCH/CB/CAF/08 (Issue 01, 05/01/2026).
// Critical alerts are strict:  value < criticallyMin  or  value > criticallyMax.
// ==================================================================================
const testAliases = {
    "FBS - Fasting Blood Sugar": [
        "FBS",
        "Fasting Blood Sugar",
        "Fasting Plasma Glucose",
        "Glucose FBS (Fasting)",
        "Glucose (Fasting)",
        "Fasting Glucose",
        "Glucose Fasting",
        "Plasma Glucose Fasting"
    ],
    "PPBS - Post Prandial Blood Sugar": [
        "PPBS",
        "Post Prandial Blood Sugar",
        "Postprandial Blood Sugar",
        "Glucose (Postprandial)",
        "Glucose Post Prandial",
        "PP Glucose",
        "Post Prandial Glucose",
        "2 Hr PPBS"
    ],
    "RBS - Random Blood Sugar": [
        "RBS",
        "Random Blood Sugar",
        "Glucose (Random)",
        "Random Glucose",
        "Glucose Random",
        "Random Plasma Glucose"
    ],
    "Glyco Hb (HBA1C)": [
        "Glycosylated Haemoglobin - Hb A1c",
        "Hb A1c (Glycosylated Haemoglobin)",
        "HbA1c (Glycosylated Haemoglobin)",
        "HbA1c",
        "Glycosylated Hb (HbA1C)",
        "Glycated Hemoglobin",
        "Glycosylated Hemoglobin",
        "Glycated Haemoglobin",
        "Glyco Hb",
        "HBA1C"
    ],
    "Urea": [
        "Blood Urea",
        "Urea (BUN)",
        "BUN"
    ],
    "Creatinine": [
        "Serum Creatinine"
    ],
    "Uric acid": [
        "Serum Uric Acid"
    ],
    "Serum Sodium": [
        "Sodium",
        "Na"
    ],
    "Serum Potassium": [
        "Potassium",
        "K"
    ],
    "Serum Chloride": [
        "Chloride",
        "Cl"
    ],
    "Serum Bi-carbonate": [
        "Bicarbonate",
        "Serum Bicarbonate",
        "HCO3"
    ],
    "Serum Calcium": [
        "Calcium",
        "Total Calcium"
    ],
    "Serum Phosphorous": [
        "Phosphorus",
        "Phosphorous",
        "Serum Phosphorus",
        "Inorganic Phosphorus"
    ],
    "Serum Magnesium": [
        "Magnesium"
    ],
    "Total Bilirubin": [
        "Bilirubin Total",
        "T. Bilirubin",
        "Serum Bilirubin Total"
    ],
    "Direct Bilirubin": [
        "Bilirubin Direct",
        "D. Bilirubin"
    ],
    "Total Protein": [
        "Protein Total",
        "Serum Total Protein"
    ],
    "AST": [
        "Aspartate Aminotransferase",
        "Aspartate Amino Transferase",
        "Aspartate Transaminase",
        "SGOT",
        "AST (SGOT)",
        "AST/SGOT"
    ],
    "ALTV": [
        "ALT",
        "Alanine Aminotransferase",
        "Alanine Amino Transferase",
        "Alanine Transaminase",
        "SGPT",
        "ALT (SGPT)",
        "ALT/SGPT"
    ],
    "ALKP": [
        "ALP",
        "Alkaline Phosphatase (ALP)",
        "Alkaline Phosphatase (ALKP)"
    ],
    "Cholesterol (Total)": [
        "Total Cholesterol",
        "Cholesterol",
        "Serum Total Cholesterol"
    ],
    "Triglycerides": [
        "Triglyceride",
        "TG",
        "Serum Triglycerides"
    ],
    "HDL Cholesterol (Direct)": [
        "HDL",
        "HDL Cholesterol",
        "HDL-C",
        "HDL Cholesterol Direct",
        "HDLC",
        "Direct HDLC",
        "Direct HDL",
        "HDL Direct",
        "Direct HDL Cholesterol"
    ],
    "LDL Cholesterol (Direct)": [
        "LDL",
        "LDL Cholesterol",
        "LDL-C",
        "LDL Cholesterol Direct",
        "LDLC",
        "Direct LDLC",
        "Direct LDL",
        "LDL Direct",
        "Direct LDL Cholesterol",
        "LDL Cholesterol (Calculated)",
        "LDL Cholesterol Calculated",
        "LDL Cholesterol (Calc)"
    ],
    "SERUM - VLDL": [
        "VLDL",
        "VLDL Cholesterol",
        "VLDL-C",
        "VLDLC",
        "Direct VLDLC",
        "Direct VLDL",
        "VLDL Cholesterol (Direct)",
        "VLDL Cholesterol (Calculated)",
        "VLDL Cholesterol Calculated",
        "VLDL Cholesterol (Calc)"
    ],
    "Total Cholesterol /HDL Ratio": [
        "TC/HDL Ratio",
        "Cholesterol HDL Ratio",
        "Total Cholesterol HDL Ratio"
    ],
    "TROP-I": [
        "Troponin I",
        "Troponin-I",
        "Trop I",
        "Cardiac Troponin I",
        "TROP I",
        "Troponin I ES",
        "Troponin-I ES",
        "Trop I ES",
        "Troponin I (ES)",
        "Troponin I Quantification"
    ],
    "CKMB": [
        "CK-MB",
        "CK MB",
        "CKMB Mass"
    ],
    "CPK TOTAL": [
        "CK-Total",
        "CK Total",
        "CPK",
        "Total CPK",
        "CK - Total",
        "Total CK"
    ],
    "(F-T3) FREE TRIIODOTHYRONINE": [
        "Free T3",
        "FT3",
        "F-T3",
        "Free Triiodothyronine"
    ],
    "(F-T4) FREE THYROXINE": [
        "Free T4",
        "FT4",
        "F-T4",
        "Free Thyroxine"
    ],
    "TSH - Thyroid Stimulating Hormone": [
        "TSH",
        "Thyroid Stimulating Hormone"
    ],
    "LDH - Lactate Dehydrogenase": [
        "LDH",
        "Lactate Dehydrogenase"
    ],
    "CA 19-9": [
        "CA19-9",
        "CA 19.9",
        "CA-19-9"
    ],
    "CEA": [
        "Carcinoembryonic Antigen",
        "Carcino Embryonic Antigen (CEA)",
        "Carcino Embryonic Antigen"
    ],
    "AFP": [
        "Alpha Fetoprotein",
        "Alpha-Fetoprotein"
    ],
    "Total PSA": [
        "Prostate Specific Antigen(PSA)",
        "PSA (Prostate Specific Antigen)",
        "PSA",
        "PSA Total",
        "Prostate Specific Antigen",
        "Total Prostate Specific Antigen"
    ],
    "BHCG - Beta Human Chorionic Gonadrotropin": [
        "Beta hCG",
        "Total Beta-hCG",
        "B-HCG",
        "Beta HCG",
        "BHCG"
    ],
    "VITAMIN D": [
        "25 OH Vitamin D",
        "25-Hydroxy Vitamin D",
        "Vit D",
        "Vitamin D Total",
        "25(OH) Vitamin D"
    ],
    "VITAMIN B12": [
        "Vit B12",
        "Cyanocobalamin",
        "Vitamin B 12"
    ],
    "Serum Ferritin": [
        "Ferritin"
    ],
    "Serum Iron": [
        "Iron",
        "Iron Total",
        "Sr Iron Total",
        "Iron, Total"
    ],
    "Amylase": [
        "Sr Amylase",
        "Serum Amylase"
    ],
    "Total Iron Binding Capacity (TIBC)": [
        "TIBC"
    ],
    "NT PRO BNP": [
        "NT-proBNP",
        "NTproBNP",
        "NT-pro BNP",
        "NT pro BNP",
        "N Terminal pro BNP"
    ],
    "iPTH": [
        "Parathyroid Hormone (PTH)",
        "ParaThyroid Harmone (PTH)",
        "Intact PTH",
        "PTH",
        "PTH Intact",
        "Parathyroid Hormone"
    ],
    "Ammonia": [
        "Plasma Ammonia",
        "Blood Ammonia"
    ],
    "CRP": [
        "C-Reactive Protein",
        "C Reactive Protein",
        "CRP Quantitative",
        "C-Reactive Protein (CRP)"
    ],
    "FASTING INSULIN": [
        "Insulin",
        "Insulin Fasting",
        "Serum Insulin",
        "Insulin (Fasting)"
    ],
    "TOTAL TESTOSTERONE": [
        "Testosterone",
        "Testosterone Total",
        "Total Testosterone"
    ],
    "FREE TESTOSTERONE": [
        "Testosterone Free"
    ],
    "PROGESTERONE": [],
    "ESTRADIOL": [
        "E2",
        "Estradiol (E2)"
    ],
    "UNCONJUGATED ESTRIOL": [
        "Estriol",
        "uE3",
        "Unconjugated Estriol (uE3)"
    ],
    "PLGF": [
        "Placental Growth Factor",
        "Placental Growth Factor (PlGF)",
        "PlGF"
    ],
    "GROWTH HORMONE": [
        "GH",
        "HGH",
        "Human Growth Hormone"
    ],
    "ERYTHROPOIETIN": [
        "EPO"
    ],
    "ANTI-TPO": [
        "Anti TPO",
        "Anti-TPO Antibody",
        "Anti Thyroid Peroxidase",
        "TPO Antibody",
        "Anti TPO Antibody"
    ],
    "ANTI-TG": [
        "Anti-Thyroglobulin Antibody",
        "Anti TG",
        "Thyroglobulin Antibody",
        "Anti Thyroglobulin"
    ],
    "ANTI-TSH RECEPTOR ANTIBODY": [
        "TRAb",
        "TSH Receptor Antibody",
        "Anti TSH Receptor",
        "Anti-TSH Receptor Antibody"
    ],
    "AMH": [
        "Anti Mullerian Hormone",
        "Anti-Mullerian Hormone"
    ],
    "TOTAL T3": [
        "T3",
        "T3 Total",
        "Total Triiodothyronine"
    ],
    "TOTAL T4": [
        "T4",
        "T4 Total",
        "Total Thyroxine"
    ],
    "BILE ACIDS": [
        "Total Bile Acids"
    ],
    "SERUM COPPER": [
        "Copper"
    ],
    "ADA": [
        "Adenosine Deaminase",
        "Serum ADA"
    ],
    "LACTATE": [
        "Lactic Acid",
        "Serum Lactate"
    ],
    "VMA": [
        "Vanillylmandelic Acid",
        "Urine VMA"
    ],
    "METANEPHRINES": [
        "Urine Metanephrines",
        "Urinary Metanephrines"
    ],
    "URINE MICROALBUMIN": [
        "Microalbumin",
        "Urinary Microalbumin"
    ],
    "URINE PHOSPHORUS": [
        "Urine Phosphorous",
        "24 Hrs Urine Phosphorus",
        "Urine Spot Phosphorus"
    ],
    "24 HRS URINE CREATININE": [
        "Urine Creatinine 24 Hrs",
        "24 Hr Urine Creatinine"
    ],
    "24 HRS URINE SODIUM": [
        "Urine Sodium 24 Hrs",
        "24 Hr Urine Sodium"
    ],
    "24 HRS URINE POTASSIUM": [
        "Urine Potassium 24 Hrs",
        "24 Hr Urine Potassium"
    ],
    "URINE PROTEIN": [
        "Urine Protein Spot",
        "Spot Urine Protein"
    ],
    "24 Hrs Urine protein": [
        "24 Hr Urine Protein",
        "Urine Protein 24 Hrs"
    ],
    "FOLIC ACID": [
        "Folate",
        "Serum Folate"
    ],
    "Gamma-glutamy Transferase (GGT)": [
        "Gamma Glutamyltransferase",
        "Gamma Glutamyl Transferase",
        "Gamma-Glutamyl Transferase",
        "Gamma-Glutamyltransferase",
        "GGTP",
        "GGT"
    ],
    // OGTT 2-hour sample (75 g load): graded with the one-step OGTT range (normal 70-140 mg/dL)
    "ONESTEP OGTT 75GMS": [
        "OGTT",
        "GTT",
        "Oral Glucose Tolerance Test",
        "Oral Glucose Tolerance Test (OGTT)",
        "OGTT - 75 gms",
        "OGTT 75 gms",
        "OGTT 75gms",
        "OGTT (75g)",
        "OGTT - 2hrs",
        "OGTT 2hrs",
        "OGTT 2 hrs",
        "OGTT 2 hr",
        "OGTT 2hr",
        "OGTT 2 hours",
        "OGTT - 2 Hours",
        "One Step OGTT",
        "One Step OGTT 75 gms",
        "One Step OGTT (75gms)",
        "ONE STEP OGTT - 75 GMS",
        "ONE STEP OGTT 75 GMS",
        "ONESTEP OGTT - 75 GMS",
        "DIPSI",
        "DIPSI (75g)"
    ],
    "GLUCOSE CHALLENGE TEST": [
        "Glucose Challenge Test",
        "Glucose Challenge Test (50gms)",
        "Glucose Challenge Test - 50 gms",
        "Glucose Challenge Test 50gms",
        "Glucose Challenge Test 50 gms",
        "Glucose Chalenge Test (50gms)",
        "Glucose Chalenge Test",
        "Oral Glucose Challenge Test",
        "Glucose Challenge",
        "GCT",
        "GCT 50g",
        "50g GCT"
    ],
    "OGTT - Fasting": [
        "OGTT Fasting",
        "OGTT (Fasting)",
        "OGTT 0hr",
        "OGTT 0 hr",
        "OGTT - 0 hr",
        "GTT Fasting",
        "GTT - Fasting",
        "GTT 0hr"
    ],
    "OGTT - 1hr": [
        "OGTT 1hr",
        "OGTT 1 hr",
        "OGTT 1 hrs",
        "OGTT - 1 hr",
        "OGTT - 1hrs",
        "OGTT 1 hour",
        "OGTT 1 hours",
        "OGTT - 1 Hour",
        "GTT 1hr",
        "GTT 1 hr",
        "GTT - 1hr",
        "GTT - 1 hr"
    ],
    "OGTT - 3hrs": [
        "OGTT 3hr",
        "OGTT 3 hr",
        "OGTT 3 hrs",
        "OGTT - 3 hr",
        "OGTT - 3hrs",
        "OGTT 3 hours",
        "GTT 3hr",
        "GTT 3 hr",
        "GTT - 3hr"
    ],
    "Creatine Kinase": [
        "SERUM - Creatine Kinase",
        "CK - Creatine Kinase",
        "Creatine Phosphokinase",
        "Creatine Kinase (CK)"
    ],
    "URINE PROTEIN CREATININE RATIO": [
        "Urine Spot Protein Creatinine Ratio",
        "Urine Spot Protein Creatine Ratio",
        "Urine Protein Creatine Ratio",
        "Spot Urine Protein Creatinine Ratio",
        "Protein Creatinine Ratio",
        "Urine PCR",
        "UPCR"
    ],
    "URINE SPOT CREATININE": [
        "Urine Spot Creatine",
        "Spot Urine Creatinine"
    ]
};



const _TEST_STOPWORDS = new Set(['serum', 'plasma', 'blood', 'level', 'levels', 'test', 'the', 'of', 'in', 'and', 'assay']);

function normalizeTestName(s) {
    return String(s == null ? '' : s)
        .replace(/[ ​]/g, ' ')
        .toLowerCase()
        .replace(/\([^)]*[\/%][^)]*\)/g, ' ')   // drop unit-style brackets e.g. "(mg/dl)"
        .replace(/&amp;/g, ' and ')
        .replace(/[^a-z0-9+.]+/g, ' ')
        .replace(/\.(?=\s|$)/g, '')
        .trim();
}

// order-independent, filler-word-free fingerprint: "Cholesterol (Total)" == "Total Cholesterol"
function testTokenKey(s) {
    return normalizeTestName(s).split(' ').filter(t => t && !_TEST_STOPWORDS.has(t)).sort().join(' ');
}

let _testIndex = null;
function _buildTestIndex() {
    const idx = new Map();
    const add = (name, key) => {
        const k = testTokenKey(name);
        if (!k) return;
        if (idx.has(k)) {
            const ex = idx.get(k);
            if (ex === null || ex === key) return;
            // same fingerprint for two different keys: fine if their data is identical, otherwise ambiguous
            if (JSON.stringify(testRanges[ex]) !== JSON.stringify(testRanges[key])) idx.set(k, null);
            return;
        }
        idx.set(k, key);
    };
    Object.keys(testRanges).forEach(key => add(key, key));
    Object.entries(testAliases).forEach(([key, list]) => {
        if (!testRanges[key]) return;
        list.forEach(a => add(a, key));
    });
    return idx;
}

function resolveTestKey(name) {
    if (!name) return null;
    if (testRanges[name]) return name;
    if (!_testIndex) _testIndex = _buildTestIndex();
    const k = testTokenKey(name);
    if (!k) return null;
    if (_testIndex.has(k)) {
        const hit = _testIndex.get(k);
        if (hit === null) { console.warn(`⚠️ [MIAS] "${name}" matches several different parameters - treating as unknown.`); return null; }
        console.log(`🔎 [MIAS] Parameter "${name}" identified as "${hit}"`);
        return hit;
    }
    return null;
}

function suggestTestKeys(name, max = 3) {
    const a = new Set(testTokenKey(name).split(' ').filter(Boolean));
    if (!a.size) return [];
    const scored = [];
    const consider = (label, key) => {
        const b = new Set(testTokenKey(label).split(' ').filter(Boolean));
        let inter = 0; a.forEach(t => { if (b.has(t)) inter++; });
        const score = inter / (a.size + b.size - inter);
        if (score >= 0.34) scored.push({ key, score });
    };
    Object.keys(testRanges).forEach(k => consider(k, k));
    Object.entries(testAliases).forEach(([k, l]) => l.forEach(x => consider(x, k)));
    const seen = new Set();
    return scored.sort((x, y) => y.score - x.score).filter(s => !seen.has(s.key) && seen.add(s.key)).slice(0, max).map(s => s.key);
}

// Parse age/gender from free text such as "35 Y / M", "2.5 yrs FEMALE", "3 Months Boy", "Age: 4 Y 2 M | Gender: Female"
function parseAgeGenderText(text) {
    const out = { years: null, days: null, gender: null };
    if (!text) return out;
    const gm = text.match(/Gender\s*:?\s*([A-Za-z]+)/i) || text.match(/\b(FEMALE|MALE|GIRL|BOY)\b/i) || text.match(/[\/|,]\s*(F|M)\s*$/i);
    if (gm) {
        const g = gm[1].toUpperCase();
        if (/^(FEMALE|GIRL|F)/.test(g)) out.gender = 'FEMALE';
        else if (/^(MALE|BOY|M)/.test(g)) out.gender = 'MALE';
    }
    const y = text.match(/(\d+(?:\.\d+)?)\s*(?:y|yr|yrs|year|years)\b/i);
    const m = text.match(/(\d+(?:\.\d+)?)\s*(?:mo|mth|mths|month|months)\b/i) || (y ? text.match(/(\d+(?:\.\d+)?)\s*m\b/i) : null);
    const d = text.match(/(\d+(?:\.\d+)?)\s*(?:d|day|days)\b/i);
    const w = text.match(/(\d+(?:\.\d+)?)\s*(?:w|wk|wks|week|weeks)\b/i);
    if (y || m || d || w) {
        const days = (y ? parseFloat(y[1]) * 365 : 0) + (m ? parseFloat(m[1]) * 30 : 0) + (w ? parseFloat(w[1]) * 7 : 0) + (d ? parseFloat(d[1]) : 0);
        out.days = days; out.years = days / 365;
    } else {
        const n = text.match(/Age\s*:?\s*(\d+(?:\.\d+)?)/i);
        if (n) { out.years = parseFloat(n[1]); out.days = out.years * 365; }
    }
    return out;
}

// ---- vHealth-specific helpers -------------------------------------------------
// Strip UI suffixes such as "Sodium value" -> "Sodium". Returns null for non-result boxes.
function cleanInputLabel(label) {
    if (!label) return null;
    let s = String(label).replace(/[\u00a0\u200b]/g, ' ').trim();
    if (/\b(reference|range|ref\.?|units?|status|flag|remarks?|comments?|notes?)\s*$/i.test(s)) return null;
    s = s.replace(/\s*\b(value|values|result|results|reading)\s*:?\s*$/i, '').trim();
    return s || null;
}

// Pick the age/sex-specific reference range and critical thresholds for this patient.
function resolveActiveRange(rangeObj, demographics) {
    let ro = rangeObj;
    if (Array.isArray(rangeObj)) {
        // legacy vHealth rule arrays: [{gender, minAgeDays, maxAgeDays, min, max} | {label,...} | {display}]
        let bestRule = null, bestScore = -1;
        const lyrs = demographics.ageDays / 365;
        for (const rule of rangeObj) {
            if (rule.display && Object.keys(rule).length === 1) { bestRule = rule; break; }
            if (rule.label !== undefined) {
                const sc = matchDemographics(rule.label, lyrs, demographics.ageDays, demographics.gender);
                if (sc !== false && sc > bestScore) { bestScore = sc; bestRule = rule; }
            } else {
                if (rule.gender && rule.gender !== 'Any' && rule.gender !== demographics.gender) continue;
                if (rule.minAgeDays !== undefined && demographics.ageDays < rule.minAgeDays) continue;
                if (rule.maxAgeDays !== undefined && demographics.ageDays >= rule.maxAgeDays) continue;
                bestRule = rule;
                break;
            }
        }
        ro = bestRule || rangeObj[rangeObj.length - 1];
    }
    const active = { criticallyMin: ro.criticallyMin, min: ro.min, max: ro.max, criticallyMax: ro.criticallyMax, display: ro.display, manualReview: ro.manualReview };
    const g = demographics.gender === 'Male' ? 'MALE' : (demographics.gender === 'Female' ? 'FEMALE' : null);
    const ageDays = demographics.ageDays, ageYrs = ageDays / 365;
    const pick = (list) => {
        let best = null, bestScore = -1;
        for (const r of list) {
            const sc = matchDemographics(r.label, ageYrs, ageDays, g);
            if (sc !== false && sc > bestScore) { bestScore = sc; best = r; }
        }
        return best;
    };
    if (ro.ranges && ro.ranges.length) {
        const m = pick(ro.ranges);
        if (m) {
            Object.assign(active, m);
            if (m.display && m.min === undefined && m.max === undefined) { active.min = undefined; active.max = undefined; }
        }
    }
    if (ro.criticalRanges && ro.criticalRanges.length) {
        const c = pick(ro.criticalRanges);
        if (c) { active.criticallyMin = c.criticallyMin; active.criticallyMax = c.criticallyMax; }
    }
    ['criticallyMin', 'min', 'max', 'criticallyMax'].forEach(k => { if (active[k] === null) active[k] = undefined; });
    if (active.display && active.min === undefined && active.max === undefined) {
        const d = active.display.replace(/[^0-9.<>]/g, '');
        if (d.startsWith('<')) active.max = parseFloat(d.substring(1));
        else if (d.startsWith('>')) active.min = parseFloat(d.substring(1));
    }
    return active;
}

function hasAnyLimit(r) {
    return r.min !== undefined || r.max !== undefined || r.criticallyMin !== undefined || r.criticallyMax !== undefined;
}

// Critical alerts are strict (Critical Alert File): value < low  or  value > high
function gradeValue(r, val) {
    if (r.criticallyMin !== undefined && val < r.criticallyMin) return "CRITICALLY LOW";
    if (r.criticallyMax !== undefined && val > r.criticallyMax) return "CRITICALLY HIGH";
    if (r.min !== undefined && val < r.min) return "LOW";
    if (r.max !== undefined && val > r.max) return "HIGH";
    return "NORMAL";
}

// The vHealth-specific Object.assign(...) above re-defines many analytes under other names with older ranges
// and no critical alerts. Point every such name at the lab-approved (NABL) entry so all names grade identically.
(function reconcileTestRanges() {
    const skip = /fluid|csf|ascitic|pleural|synovial|peritoneal|pericardial|profile|panel/i;
    const authIdx = new Map();
    const add = (name, key) => { const k = testTokenKey(name); if (k && !authIdx.has(k)) authIdx.set(k, key); };
    Object.keys(authoritativeRanges).forEach(k => {
        if (skip.test(k)) return;
        const r = authoritativeRanges[k];
        if (r.display && r.min === undefined && r.max === undefined) return;
        add(k, k);
    });
    Object.entries(testAliases).forEach(([k, list]) => { if (authoritativeRanges[k]) list.forEach(a => add(a, k)); });
    let replaced = 0;
    Object.keys(testRanges).forEach(k => {
        if (skip.test(k)) return;
        const auth = authIdx.get(testTokenKey(k));
        if (auth && testRanges[k] !== authoritativeRanges[auth]) { testRanges[k] = authoritativeRanges[auth]; replaced++; }
    });
    Object.keys(authoritativeRanges).forEach(k => { if (!testRanges[k]) testRanges[k] = authoritativeRanges[k]; });
    console.log('[MIAS] Reconciled ' + replaced + ' vHealth parameter names with lab-approved ranges.');
})();



// ==================================================================================
// PARAMETER MATCHING HELPERS
// ==================================================================================

/**
 * Build a normalized lookup map from testRanges.
 * Maps multiple variations of each name to the same range.
 */
function buildParamLookup() {
    const lookup = {};
    for (const [name, range] of Object.entries(testRanges)) {
        if (range.display && range.min === undefined) continue;

        const key = name.trim().toUpperCase();
        if (!lookup[key]) lookup[key] = { name, range };

        const stripped = name.replace(/^(SERUM|PLASMA|Serum|Plasma)\s*[-–]\s*/i, '').trim().toUpperCase();
        if (stripped && stripped !== key && !lookup[stripped]) {
            lookup[stripped] = { name, range };
        }

        const parenMatch = name.match(/\(([^)]+)\)/);
        if (parenMatch) {
            const abbr = parenMatch[1].trim().toUpperCase();
            if (!lookup[abbr] && !/^(DIRECT|TOTAL|CALCULATED|CALC|FASTING|RANDOM|SERUM|PLASMA|NEWBORN|ADULT|CHILD|CHILDREN|MALE|FEMALE|SPOT|MORNING|EVENING)$/.test(abbr)) lookup[abbr] = { name, range };
        }
    }
    return lookup;
}

const paramLookup = buildParamLookup();

// Pre-compile Regexes for extreme high performance
const precompiledRegexes = Object.keys(paramLookup)
    .sort((a, b) => b.length - a.length)
    .filter(key => key.length >= 2)
    .map(key => ({
        key,
        regex: new RegExp(`(^|[^A-Z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Z0-9]|$)`)
    }));

function matchDemographics(label, ageYrs, ageDays, gender) {
    if (!label) return false;
    const L = label.toLowerCase();

    // Prevent matching severity bands as the baseline normal range
    if (L.match(/(high|low|borderline|deficient|insufficient|equivocal|diabetic|rule-in|hyper)/)) {
        return false;
    }

    let score = 0;

    const hasMale = L.includes("male") && !L.includes("female");
    const hasFemale = L.includes("female");
    if (hasMale && gender !== "MALE") return false;
    if (hasFemale && gender !== "FEMALE") return false;
    if (hasMale || hasFemale) score += 10;

    if (L.includes("adult")) { if (ageYrs < 18) return false; score += 5; }
    if (L.includes("infant") || L.includes("newborn")) { if (ageYrs >= 2) return false; score += 5; }
    if (L.includes("child")) { if (ageYrs >= 18 || ageYrs < 1) return false; score += 5; }
    if (L.includes("preterm") || L.includes("premature")) { if (ageDays > 30) return false; score += 5; }

    const ltMatch = L.match(/<\s*([\d\.]+)\s*(y|yr|years?|m|months?|d|days?)/);
    if (ltMatch) {
        const v = parseFloat(ltMatch[1]), u = ltMatch[2];
        const td = u.startsWith('y') ? v * 365 : (u.startsWith('m') ? v * 30 : v);
        if (ageDays >= td) return false;
        score += 15;
    }
    const gtMatch = L.match(/(>|>=|≥|above)\s*([\d\.]+)\s*(y|yr|years?|m|months?|d|days?)/);
    if (gtMatch) {
        const v = parseFloat(gtMatch[2]), u = gtMatch[3];
        const td = u.startsWith('y') ? v * 365 : (u.startsWith('m') ? v * 30 : v);
        if (ageDays <= td) return false;
        score += 15;
    }
    const rangeMatch = L.match(/([\d\.]+)\s*(y|yr|years?|m|months?|d|days?)?\s*(?:-|to)\s*([\d\.]+)\s*(y|yr|years?|m|months?|d|days?)/);
    if (rangeMatch) {
        const v1 = parseFloat(rangeMatch[1]), u1 = rangeMatch[2] || rangeMatch[4];
        const v2 = parseFloat(rangeMatch[3]), u2 = rangeMatch[4];
        const d1 = u1.startsWith('y') ? v1 * 365 : (u1.startsWith('m') ? v1 * 30 : v1);
        const d2 = u2.startsWith('y') ? v2 * 365 : (u2.startsWith('m') ? v2 * 30 : v2);
        if (ageDays < d1 || ageDays > d2) return false;
        score += 20;
    }
    return score;
}

/**
 * Returns true if a string looks like a reference/normal range rather than
 * a single measured result — e.g. "5-100", "5 - 100", "<100", ">5", "5 to 100".
 * Used to avoid accidentally reading a value out of the "Reference Range"
 * column/box instead of the actual result box (this was happening
 * intermittently for parameters like LDL / VLDL).
 */
function isRangeLikeValue(str) {
    if (!str) return false;
    const s = str.trim();
    if (!s) return false;
    if (/^[<>]=?\s*\d/.test(s) || /^[≤≥]\s*\d/.test(s)) return true;
    if (/\d\s*[-–—]\s*\d/.test(s)) return true;
    if (/\d\s*\bto\b\s*\d/i.test(s)) return true;
    return false;
}

// ---- Unrecognised-parameter logger ---------------------------------------------
// Records every label that could not be matched, with report/patient context and the
// closest known names. Persisted in localStorage so it survives page reloads.
// Console helpers:  miasUnrecognised() -> table,  miasUnrecognisedDownload() -> CSV file,
//                   miasUnrecognisedClear() -> reset.
const MIAS_UNREC_KEY = 'mias_unrecognised_log';
function _miasUnrecLoad() {
    try { return JSON.parse(localStorage.getItem(MIAS_UNREC_KEY) || '[]'); } catch (e) { return []; }
}
function logUnrecognisedParam(rawLabel, cleaned, suggestions) {
    try {
        let rep = {};
        try { rep = (typeof getReportKey === 'function' && getReportKey()) || {}; } catch (e) { }
        const log = _miasUnrecLoad();
        const norm = testTokenKey(cleaned || rawLabel);
        let entry = log.find(e => e.token === norm);
        const now = new Date().toISOString();
        if (entry) {
            entry.count++;
            entry.lastSeen = now;
            entry.lastReport = rep.key || entry.lastReport;
        } else {
            log.push({
                label: rawLabel, cleaned: cleaned, token: norm,
                closest: suggestions || [],
                report: rep.title || '', patientId: rep.pid || '', lastReport: rep.key || '',
                url: location.pathname,
                count: 1, firstSeen: now, lastSeen: now
            });
        }
        localStorage.setItem(MIAS_UNREC_KEY, JSON.stringify(log.slice(-500)));
    } catch (e) { /* logging must never break approval */ }
}
window.miasUnrecognised = function () { const l = _miasUnrecLoad(); console.table(l); return l; };
window.miasUnrecognisedClear = function () { localStorage.removeItem(MIAS_UNREC_KEY); console.log('[MIAS] Unrecognised-parameter log cleared.'); };
window.miasUnrecognisedDownload = function () {
    const l = _miasUnrecLoad();
    const cols = ['label', 'cleaned', 'closest', 'report', 'patientId', 'count', 'firstSeen', 'lastSeen'];
    const esc = v => '"' + String(Array.isArray(v) ? v.join(' / ') : (v == null ? '' : v)).replace(/"/g, '""') + '"';
    const csv = [cols.join(',')].concat(l.map(e => cols.map(c => esc(e[c])).join(','))).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'mias_unrecognised_parameters.csv';
    a.click();
};

/**
 * Try to match a label string against the paramLookup.
 */
function matchLabelToParam(labelText) {
    if (!labelText) return null;
    const cleaned = cleanInputLabel(labelText);
    if (!cleaned) return null;
    const upper = cleaned.toUpperCase();

    if (paramLookup[upper]) return paramLookup[upper];

    const stripped = upper.replace(/^(SERUM|PLASMA)\s*[-–]\s*/i, '').trim();
    if (stripped && paramLookup[stripped]) return paramLookup[stripped];

    // Order-/filler-word-insensitive + alias match ("Sodium", "Total Cholesterol", "SGOT", ...)
    const resolved = resolveTestKey(cleaned);
    if (resolved && testRanges[resolved] && !(testRanges[resolved].display && testRanges[resolved].min === undefined && testRanges[resolved].max === undefined)) {
        return { name: resolved, range: testRanges[resolved] };
    }

    for (let i = 0; i < precompiledRegexes.length; i++) {
        if (precompiledRegexes[i].regex.test(upper)) {
            return paramLookup[precompiledRegexes[i].key];
        }
    }

    const sug = suggestTestKeys(cleaned);
    logUnrecognisedParam(labelText, cleaned, sug);
    console.log('❓ [MIAS] Unrecognised parameter label "' + labelText + '"' + (sug.length ? ' (closest: ' + sug.join(' / ') + ')' : ''));
    return null;
}

// ---- Specimen awareness (urine vs serum/plasma vs body fluid) -------------------
// The finding label is usually just "Creatinine" / "Sodium"; the specimen is only in the report
// title ("URINE - Creatinine", "SERUM - Sodium", "24 HRS URINE - Sodium"). Use it so a urine value is
// never graded against a serum range (and vice versa).
function _miasActiveLabScope() {
    const hs = document.querySelectorAll('h1, h2');
    for (let i = 0; i < hs.length; i++) {
        const h = hs[i];
        if (h.closest && h.closest('#mias-pv')) continue;
        if (/^\s*Lab Result Approvals\s*$/i.test(h.textContent || '')) {
            return h.closest('.motion-dialog, [role="dialog"], .aqua-pop') || h.closest('main') || document;
        }
    }
    return document;
}
function getReportSpecimen() {
    const scope = _miasActiveLabScope();
    const act = scope.querySelector('button[aria-pressed="true"]');
    let t = act ? ((act.innerText || '').split('\n').map(s => s.trim()).filter(Boolean)[0] || '') : '';
    if (!t || /\d{10,}/.test(t)) t = getCardTitle().title || '';
    const T = t.toUpperCase();
    let specimen = null;
    if (/URINE|URINARY/.test(T)) specimen = /24\s*-?\s*H/.test(T) ? 'URINE24' : 'URINE';
    else if (/\b(CSF|FLUID|ASCITIC|PLEURAL|SYNOVIAL|PERITONEAL|PERICARDIAL)\b/.test(T)) specimen = 'FLUID';
    else if (/\b(SERUM|PLASMA|BLOOD)\b/.test(T)) specimen = 'SERUM';
    return { specimen, title: t };
}
function specimenAllows(paramName, spec) {
    if (!spec || !spec.specimen) return true;
    const urine = /urine|urinary/i.test(paramName);
    const fluid = /fluid|csf|ascitic|pleural|synovial|peritoneal|pericardial/i.test(paramName);
    if (spec.specimen === 'URINE' || spec.specimen === 'URINE24') return urine;
    if (spec.specimen === 'FLUID') return fluid;
    return !urine && !fluid; // serum / plasma / blood
}
function _findLbl0(input, fallback) {
    try { return findLabelForInput(input) || fallback; } catch (e) { return fallback; }
}
function matchLabelForSpecimen(labelText, spec) {
    if (!spec || !spec.specimen) return matchLabelToParam(labelText); // specimen unknown: old behaviour
    const quiet = (s) => { const w = console.warn; console.warn = () => { }; try { return matchLabelToParam(s); } finally { console.warn = w; } };
    const base = cleanInputLabel(labelText) || labelText;
    const bare = base.replace(/^\s*(serum|plasma|blood|spot\s+urine|urine\s+spot|24\s*-?\s*h(?:rs?|ours?)?\s+urine|urine)\s*[-–:]?\s*/i, '').trim() || base;
    let cands;
    if (spec.specimen === 'URINE24') cands = ['24 Hrs Urine ' + bare, 'Urine ' + bare + ' 24 Hrs', spec.title, labelText];
    else if (spec.specimen === 'URINE') cands = ['Urine ' + bare, 'Urine Spot ' + bare, 'Spot Urine ' + bare, spec.title, labelText];
    else if (spec.specimen === 'FLUID') cands = [spec.title, labelText];
    else cands = [labelText, spec.title, bare, 'Serum ' + bare];
    for (const c of cands) {
        if (!c) continue;
        const m = quiet(c);
        if (m && specimenAllows(m.name, spec)) {
            console.log(`🧪 [MIAS] ${spec.specimen} "${labelText}" → "${m.name}"`);
            return m;
        }
    }
    console.log(`❓ [MIAS] No ${spec.specimen} range for "${labelText}" (report "${spec.title}") — not using another specimen's range.`);
    logUnrecognisedParam(spec.specimen + ': ' + labelText, spec.specimen + ' ' + base, suggestTestKeys(spec.specimen === 'SERUM' ? base : 'urine ' + bare).filter(k => specimenAllows(k, spec)));
    return null;
}

/**
 * Given an input element, find its label text by walking the DOM.
 */
function findLabelForInput(inputEl) {
    const raw = _findLabelRaw(inputEl);
    // vHealth finding cards label the box just "Value"; the parameter name ("ALT") is the card heading.
    const t = (raw || '').replace(/\s+/g, ' ').trim();
    // Generic text (Value / Result / Normal badge / ...) is not a parameter name. Reference / Range /
    // Status / Flag / Units labels are kept as-is: other code uses them to skip non-result boxes.
    if (!t || (_GENERIC_LABEL_WORDS.test(t) && !/reference|range|status|flag|unit|remark|comment|note/i.test(t))) {
        const h = findFindingHeading(inputEl);
        if (h) return h;
    }
    return raw;
}

const _GENERIC_LABEL_WORDS = /^(value|values|result|results|reading|reference|ref\.?|range|status|flag|units?|normal|abnormal|high|low|critical(ly)?( (high|low))?|remarks?|comments?|notes?|view|findings?|\d+ total)\s*:?$/i;
function findFindingHeading(inputEl) {
    let current = inputEl;
    for (let depth = 0; depth < 8; depth++) {
        const parent = current.parentElement;
        if (!parent || ['BODY', 'HTML', 'MAIN'].includes(parent.tagName)) break;
        const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT, null);
        let node;
        while ((node = walker.nextNode())) {
            if (!(inputEl.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING)) continue;
            const t = node.textContent.replace(/\s+/g, ' ').trim();
            if (t.length > 1 && !_GENERIC_LABEL_WORDS.test(t)) return t; // earliest non-generic text = heading
        }
        current = parent;
    }
    return null;
}

function _findLabelRaw(inputEl) {
    const ariaLabel = inputEl.getAttribute('aria-label');
    if (ariaLabel && ariaLabel.trim().length > 1) return ariaLabel.trim();

    const inputId = inputEl.id;
    if (inputId) {
        const label = document.querySelector(`label[for="${CSS.escape(inputId)}"]`);
        if (label) return label.textContent.trim();
    }

    let current = inputEl;
    for (let depth = 0; depth < 10; depth++) {
        const parent = current.parentElement;
        if (!parent || ['BODY', 'HTML', 'MAIN'].includes(parent.tagName)) break;

        const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT, null);
        const textParts = [];
        let node;
        while ((node = walker.nextNode())) {
            if (inputEl.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) {
                const txt = node.textContent.trim();
                if (txt.length > 1) textParts.push(txt);
            }
        }

        if (textParts.length > 0) {
            return textParts[textParts.length - 1];
        }

        current = parent;
    }

    let prevEl = inputEl.previousElementSibling;
    while (prevEl) {
        if (!prevEl.querySelector('input') && !prevEl.querySelector('select')) {
            const text = prevEl.textContent.trim();
            if (text.length > 1 && text.length < 80) return text;
        }
        prevEl = prevEl.previousElementSibling;
    }

    return null;
}


/**
 * The report title at the top of the card (e.g. "SERUM - Direct Bilirubin") carries the
 * specimen (serum / urine / ...), whereas the label inside FINDINGS is only "Direct Bilirubin".
 * For single-result cards, prefer the title when it resolves to a known test; otherwise fall
 * back to the finding label.
 */
function preferCardTitle(input, findingLabel) {
    try {
        const title = getCardTitle().title;
        if (!title || title === findingLabel) return findingLabel;
        const scope = input.closest('main') || document;
        const resultInputs = Array.from(scope.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])')).filter(i => {
            if (i.closest('nav') || i.closest('header')) return false;
            const r = i.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return false;
            return !/(reference|range|units?|status|flag|remarks?|comments?|notes?)\s*$/i.test(i.getAttribute('aria-label') || '');
        });
        if (resultInputs.length !== 1) return findingLabel;
        const originalWarn = console.warn;
        let m;
        console.warn = () => { };
        try { m = matchLabelToParam(title); } finally { console.warn = originalWarn; }
        return m ? title : findingLabel;
    } catch (e) {
        return findingLabel;
    }
}


function _miasBtnLines(b) {
    if (!b) return [];
    const t = b.innerText || '';
    if (t.includes('\n')) return t.split('\n').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const out = [];
    b.querySelectorAll('*').forEach(el => {
        if (el.children.length) return;
        const x = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (x) out.push(x);
    });
    return out.length ? out : [t.trim()].filter(Boolean);
}

/**
 * Identify the report on screen by the first test name (bold title at the top of the card)
 * plus the patient ID that follows it, e.g. "Fasting Blood Sugar (FBS) | 22111420055".
 */
function getReportKey() {
    // Prefer the selected list item: its text (test name + patient + ID) is unique per report.
    // The page heading ("Lab Result Approvals") is identical for every report and made every
    // report after the first look "already approved".
    const scope = _miasActiveLabScope();
    const act = scope.querySelector('button[aria-pressed="true"]');
    if (act) {
        const lines = _miasBtnLines(act);
        const idLine = lines.find(l => /\d{10,}/.test(l)) || '';
        const idm = idLine.match(/\d{10,}/) || (act.textContent || '').match(/\d{10,}/);
        if (lines.length && idm) {
            return { title: lines[0], pid: idm[0], key: lines[0] + ' | ' + (idLine || idm[0]) };
        }
    }
    const { title, el } = getCardTitle();
    let pid = '';
    if (el) {
        const txt = (el.nextElementSibling ? el.nextElementSibling.textContent : (el.parentElement ? el.parentElement.textContent : '')) || '';
        const m = txt.match(/\d{10,}/);
        if (m) pid = m[0];
    }
    // Without a patient ID the key is not unique, so don't use it for the double-approve guard.
    return { title, pid, key: title && pid ? title + ' | ' + pid : '' };
}


/**
 * Name of the report at the top of the card. Falls back through several sources because the
 * title element is not always an <h2>.
 */
function getCardTitle() {
    const clean = (t) => (t || '').split(/\r?\n/)[0].replace(/\s+/g, ' ').trim();
    const ok = (t) => t && t.length > 2 && t.length < 120 && !/^\d+\s*\/\s*\d+$/.test(t) && !/^lab result approvals$/i.test(t);
    const scope = _miasActiveLabScope();
    const act = scope.querySelector('button[aria-pressed="true"]');
    for (const sel of ['p.font-bold.leading-tight', 'main h2', 'main h1', 'main h3', '[role="heading"]']) {
        const e = scope.querySelector(sel);
        if (e && ok(clean(e.innerText || e.textContent))) return { title: clean(e.innerText || e.textContent), el: e };
    }
    // the line just above the patient "Name - 1234567890" line
    const scopeSel = scope === document ? 'main p, main div, main span' : 'p, div, span';
    const all = Array.from(scope.querySelectorAll(scopeSel)).filter(e => e.children.length === 0 || e.children.length < 3);
    const idEl = all.find(e => /\d{10,}/.test(e.textContent || '') && (e.textContent || '').length < 80);
    if (idEl) {
        let prev = idEl.previousElementSibling || (idEl.parentElement && idEl.parentElement.previousElementSibling);
        if (prev && ok(clean(prev.innerText || prev.textContent))) return { title: clean(prev.innerText || prev.textContent), el: prev };
    }
    // the selected patient button in the list: first line is the test name
    if (act) {
        const first = clean(act.innerText);
        if (ok(first) && !/\d{10,}/.test(first)) return { title: first, el: act };
    }
    return { title: '', el: null };
}


// ==================================================================================
// TOAST NOTIFICATION SYSTEM
// ==================================================================================
function showMiasToast(messageHTML, isSuccess = true) {
    const toast = document.createElement('div');
    toast.innerHTML = messageHTML;
    toast.style.position = 'fixed';
    toast.style.bottom = '80px';
    toast.style.right = '20px';
    toast.style.backgroundColor = isSuccess ? '#16a34a' : '#ef4444';
    toast.style.color = '#fff';
    toast.style.padding = '16px 24px';
    toast.style.borderRadius = '12px';
    toast.style.zIndex = '9999999';
    toast.style.boxShadow = '0 10px 15px -3px rgba(0,0,0,0.2), 0 4px 6px -2px rgba(0,0,0,0.1)';
    toast.style.fontWeight = '500';
    toast.style.fontSize = '14px';
    toast.style.lineHeight = '1.6';
    toast.style.fontFamily = 'system-ui, -apple-system, sans-serif';
    toast.style.transition = 'all 0.5s cubic-bezier(0.4, 0, 0.2, 1)';
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(20px)';
    toast.style.maxWidth = '400px';
    toast.style.maxHeight = '60vh';
    toast.style.overflowY = 'auto';

    const existingToasts = document.querySelectorAll('.mias-toast');
    toast.className = 'mias-toast';

    let bottomPos = 80;
    existingToasts.forEach(t => {
        bottomPos += t.offsetHeight + 16;
    });
    toast.style.bottom = `${bottomPos}px`;

    document.body.appendChild(toast);

    requestAnimationFrame(() => {
        toast.style.opacity = '1';
        toast.style.transform = 'translateY(0)';
    });

    // Shorter toast duration during auto-approve to reduce DOM clutter
    const toastDuration = (sessionStorage.getItem('mias_auto_running') === 'true') ? 3000 : 6000;
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(20px)';
        setTimeout(() => toast.remove(), 500);
    }, toastDuration);
}


// ==================================================================================
// CORE ANALYSIS — ASSISTANT MODE
// Validates all inputs on screen, highlights results, selects grade.
// NEVER clicks approve — that's the user's job.
// ==================================================================================

/**
 * INPUT-FIRST validation approach.
 * Finds all INPUT fields in the report pane, reads their label, and looks
 * them up in the testRanges dictionary using flexible matching.
 * Sets the appropriate grade/flag dropdowns but does NOT approve.
 */

// --- DRAG-TO-MOVE HELPER (makes floating buttons/badges/dialogs smoothly movable) ---
const _MIAS_IS_FETCHER = window.top !== window && /[?&]mias_fetcher=1/.test(location.search);

function _miasMakeDraggable(el, opts = {}) {
    if (!el || el.dataset.miasDraggable === '1') return;
    el.dataset.miasDraggable = '1';
    const handle = opts.handle || el;
    const storageKey = opts.storageKey || '';
    const useTransform = !!opts.useTransform;

    handle.style.cursor = 'grab';
    handle.style.userSelect = 'none';
    handle.style.touchAction = 'none';

    const clampFixed = (left, top) => {
        const r = el.getBoundingClientRect();
        const maxL = Math.max(4, window.innerWidth - r.width - 4);
        const maxT = Math.max(4, window.innerHeight - r.height - 4);
        return {
            left: Math.min(Math.max(4, left), maxL),
            top: Math.min(Math.max(4, top), maxT)
        };
    };

    if (storageKey && !useTransform) {
        try {
            const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
            if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
                requestAnimationFrame(() => {
                    if (!el.isConnected) return;
                    const pos = clampFixed(saved.left, saved.top);
                    el.style.left = pos.left + 'px';
                    el.style.top = pos.top + 'px';
                    el.style.right = 'auto';
                    el.style.bottom = 'auto';
                    el.style.transform = 'none';
                });
            }
        } catch (e) { }
    }

    let dragging = false, moved = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;
    let tx = 0, ty = 0;

    handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (handle !== el && e.target.closest('button, input, select, textarea, a, [contenteditable]')) return;
        dragging = true;
        moved = false;
        startX = e.clientX;
        startY = e.clientY;
        if (!useTransform) {
            const r = el.getBoundingClientRect();
            origLeft = r.left;
            origTop = r.top;
        }
        handle.style.cursor = 'grabbing';
        try { handle.setPointerCapture(e.pointerId); } catch (_) { }
    });

    handle.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && Math.hypot(dx, dy) < 4) return;
        moved = true;
        if (useTransform) {
            el.style.transform = `translate3d(${tx + dx}px, ${ty + dy}px, 0)`;
        } else {
            const pos = clampFixed(origLeft + dx, origTop + dy);
            el.style.left = pos.left + 'px';
            el.style.top = pos.top + 'px';
            el.style.right = 'auto';
            el.style.bottom = 'auto';
            el.style.transform = 'none';
        }
    });

    const endDrag = (e) => {
        if (!dragging) return;
        dragging = false;
        handle.style.cursor = 'grab';
        try { handle.releasePointerCapture(e.pointerId); } catch (_) { }
        if (moved) {
            if (useTransform) {
                tx += (e.clientX - startX);
                ty += (e.clientY - startY);
            } else if (storageKey) {
                const r = el.getBoundingClientRect();
                try { localStorage.setItem(storageKey, JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) })); } catch (_) { }
            }
            const suppressClick = (ev) => { ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation(); };
            el.addEventListener('click', suppressClick, { capture: true, once: true });
            setTimeout(() => el.removeEventListener('click', suppressClick, { capture: true }), 100);
        }
    };

    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);

    if (!useTransform) {
        window.addEventListener('resize', () => {
            if (!el.isConnected || el.style.left === '' || el.style.left === 'auto') return;
            const r = el.getBoundingClientRect();
            const pos = clampFixed(r.left, r.top);
            el.style.left = pos.left + 'px';
            el.style.top = pos.top + 'px';
        });
    }
}

// --- NEW DEMOGRAPHIC LOGIC ---
function extractPatientDemographics() {
    let ageDays = 30 * 365; // Default 30 yrs
    let gender = 'Any';
    const checkSpans = (spans) => {
        for (const span of spans) {
            if (span.closest && span.closest('#mias-pv')) continue;
            const text = (span.textContent || '').trim();
            if (!text || text.length > 60) continue;
            const looksLikeDemo = (text.includes('/') && (/\b(male|female)\b/i.test(text) || /\b\d+\s*[ymd]\b/i.test(text)))
                || /\b\d+(?:\.\d+)?\s*(?:yrs?|years?|mos?|months?|days?)\s*[·•|/,-]?\s*(?:male|female)\b/i.test(text);
            if (looksLikeDemo) {
                const parsed = parseAgeGenderText(text);
                if (parsed.gender === 'FEMALE') gender = 'Female';
                else if (parsed.gender === 'MALE') gender = 'Male';
                if (parsed.days !== null) ageDays = parsed.days;
                return true;
            }
        }
        return false;
    };
    // Check targeted badge spans first before scanning all spans; use textContent to avoid layout thrashing
    const labScope = _miasActiveLabScope();
    if (!checkSpans(labScope.querySelectorAll('span.bg-blue-50.text-blue-700, span.rounded-full'))) {
        const mainScope = labScope !== document ? labScope : (document.querySelector('main') || document.body);
        checkSpans(mainScope.querySelectorAll('span'));
    }
    return { ageDays, gender };
}

const processedInputs = new Set();
let _miasIsAnalyzing = false; // Re-entrancy guard

async function analyzeAndSetGrade(isRetry = false, opts = {}) {
    const _skipDelay = !!(opts && opts.skipDelay);
    const _readOnly = !!(opts && opts.readOnly);
    // Re-entrancy guard: prevent stacked calls from observers
    if (_miasIsAnalyzing && !isRetry) {
        console.log('⏭️ [MIAS] Analysis already running, skipping re-entrant call.');
        return;
    }
    // After an approval the site re-selects the FIRST row of the list. If that row is one we already
    // skipped (critical / unrecognised), jump straight to the next untouched report instead of redoing it.
    if (sessionStorage.getItem('mias_auto_running') === 'true' && typeof window._miasBtnKey === 'function') {
        const _act = document.querySelector('button[aria-pressed="true"]');
        let _sk = [];
        try { _sk = JSON.parse(sessionStorage.getItem('mias_skipped_keys') || '[]'); } catch (e) { }
        const _k = _act ? window._miasBtnKey(_act) : '';
        if (_k && _sk.includes(_k)) {
            console.log(`⏭️ [MIAS] "${_k}" was already skipped — jumping to the next unprocessed report.`);
            window.miasAutomatedActionTriggered = true;
            if (typeof window.miasMoveToNextPatient === 'function') window.miasMoveToNextPatient(true);
            return;
        }
    }
    _miasIsAnalyzing = true;
    processedInputs.clear(); // Clear stale references from previous runs
    let finalGrade = "Normal";
    let currentTestValues = {};
    try {
        window._miasLastActionTime = Date.now();
        if (!_skipDelay) await new Promise(r => setTimeout(r, 60)); // Skip delay when caller already waited for load

        const demographics = extractPatientDemographics();

        let lowCount = 0, highCount = 0, criticallyLowCount = 0, criticallyHighCount = 0;
        let paramsFound = 0;
        const toastLogs = [];
        const processedParams = new Set();
        currentTestValues = {}; // (declared above analyzeAndSetGrade's try block so it survives past finally)

        // ======================================================================
        // STRATEGY 1: INPUT-FIRST — Find all inputs on the page, read their labels
        // ======================================================================
        const _inputScope = _miasActiveLabScope();
        const allInputs = Array.from(_inputScope.querySelectorAll(
            'input[type="text"], input[type="number"], input:not([type])'
        )).filter(inp => {
            if (inp.type === 'search' || inp.type === 'password' || inp.type === 'email') return false;
            if (inp.closest('#mias-pv') || inp.closest('nav') || inp.closest('header')) return false;
            if (inp.offsetParent === null) return false;
            return true;
        });

        const _spec = getReportSpecimen();
        // Protein/Creatinine ratio reports: only the RATIO is graded; every other finding on the card
        // (spot protein, spot creatinine) gets the same status as the ratio.
        const _pcrMode = /protein\W*creat\w*\W*ratio|\bU?PCR\b/i.test(_spec.title || '');
        const _pcrRows = [];
        let _pcrRatio = null;
        window._miasExtraApproveDelay = 0;

        for (const input of allInputs) {
            const _ariaLbl = (input.getAttribute('aria-label') || '').toLowerCase();
            if (/\b(reference|range|units?|status|flag|remarks?|comments?|notes?)\s*$/.test(_ariaLbl)) continue; // not the result box
            const valStr = (input.value || '').trim();
            if (!valStr) continue;
            if (/^\s*([<>]=?|≤|≥)\s*\d/.test(valStr)) {
                // "<5" / ">100" is a real result unless this box is labelled as the reference range
                if (/reference|range/i.test(findLabelForInput(input) || '')) continue;
            } else if (isRangeLikeValue(valStr)) continue; // Looks like a reference-range string (e.g. "5-100"), not an actual result value — skip it so the real result box gets used instead.

            // Check for text-based tests first
            const labelText = preferCardTitle(input, findLabelForInput(input));
            if (labelText && textBasedTests.some(t => labelText.toUpperCase().includes(t.toUpperCase()))) {
                const resultText = valStr.toUpperCase();
                if (resultText.includes("REACTIVE") && !resultText.includes("NON")) {
                    highCount++;
                    input.style.cssText += '; background-color: #ffc107 !important; color: black !important; font-weight: bold !important;';
                    toastLogs.push(`⚠️ <strong>${labelText}</strong>: ${valStr} <span style="opacity: 0.8; font-size: 0.9em;">(REACTIVE)</span>`);
                    currentTestValues[labelText] = valStr + " (REACTIVE)";
                } else if (resultText.includes("NON-REACTIVE") || resultText.includes("NON REACTIVE")) {
                    input.style.cssText += '; background-color: #28a745 !important; color: white !important;';
                    toastLogs.push(`✅ <strong>${labelText}</strong>: ${valStr} <span style="opacity: 0.8; font-size: 0.9em;">(Non-Reactive)</span>`);
                    currentTestValues[labelText] = valStr + " (Non-Reactive)";
                }
                paramsFound++;
                continue;
            }

            // Results like "<0.5" / ">200": grade on the bound nudged to the stated side.
            const _cmp = valStr.match(/^\s*([<>]=?|≤|≥)\s*(\d+(?:[.,]\d+)?)/);
            let val = _cmp ? parseFloat(_cmp[2].replace(',', '.')) : parseFloat(valStr.replace(/,(?=\d{1,2}\b)/, '.'));
            if (_cmp) val = (_cmp[1][0] === '<' || _cmp[1] === '≤') ? val * 0.999 : val * 1.001;
            if (isNaN(val)) continue;

            if (!labelText) {
                console.log('❓ [MIAS] No label found for result box (value "' + valStr + '") - cannot identify parameter.');
                logUnrecognisedParam('(no label) value=' + valStr, '(no label) ' + valStr, []);
                continue;
            }
            if (_pcrMode) _pcrRows.push({ input, label: _findLbl0(input, labelText), val });

            // Try the chosen label first, then every other plausible name for this result (card title,
            // finding label, and each with the specimen prefix such as "SERUM - " removed).
            const _cardTitle = getCardTitle().title;
            const _findLbl = findLabelForInput(input) || '';
            const _stripSpec = (t) => String(t || '').replace(/^\s*(serum|plasma|urine|blood|csf|fluid|stool|whole blood)\s*[-:–]\s*/i, '').trim();
            const _cands = [labelText, _cardTitle, _findLbl, _stripSpec(_cardTitle), _stripSpec(_findLbl)].filter((v, i, a) => v && a.indexOf(v) === i);
            let match = null;
            const _w = console.warn; console.warn = () => { };
            try {
                for (const c of _cands) {
                    const m = matchLabelToParam(c);
                    if (m && specimenAllows(m.name, _spec)) { match = m; break; } // urine card -> urine range only, serum card -> serum only
                }
            } finally { console.warn = _w; }
            // Not found as-is: try specimen-prefixed names ("Urine Creatinine", "24 Hrs Urine Sodium", ...).
            if (!match) match = matchLabelForSpecimen(_findLbl || labelText, _spec);
            console.log(`🔎 [MIAS debug] specimen=${_spec.specimen || 'unknown'} value="${valStr}" title="${_cardTitle}" findingLabel="${_findLbl}" -> ${match ? match.name : 'NO MATCH'}`);
            if (!match) continue;

            let { name: paramName, range } = match;

            // Evaluate age/sex specific reference range + critical thresholds
            range = resolveActiveRange(range, demographics);

            if (!_pcrMode && processedParams.has(paramName)) continue;
            processedParams.add(paramName);

            paramsFound++;
            console.log(`🔍 [vHealth Assistant] Matched: "${labelText}" → "${paramName}" (value=${val})`);

            if (range.manualReview) {
                toastLogs.push(`⚠️ <strong>${paramName}</strong>: ${val} <span style="opacity: 0.8; font-size: 0.9em;">(Manual review: ${range.manualReview})</span>`);
                continue;
            }
            if (!hasAnyLimit(range)) {
                toastLogs.push(`✅ <strong>${paramName}</strong>: ${val} <span style="opacity: 0.8; font-size: 0.9em;">(Display-only range)</span>`);
                continue;
            }

            let status = gradeValue(range, val);
            if (_pcrMode) {
                const _lbl = _findLbl0(input, labelText);
                if (!_pcrRatio && (/ratio/i.test(_lbl) || (/ratio/i.test(paramName) && /protein/i.test(paramName) && !/^\s*urine\s+spot\s+(protein|creat\w*)\s*$/i.test(_lbl)))) {
                    _pcrRatio = { input, status, paramName, val };
                    console.log(`📐 [MIAS] Ratio "${_lbl}" = ${val} → ${status}`);
                }
                continue; // grading/flags for the whole card are applied after the loop from the ratio
            }
            if (status === "CRITICALLY LOW") criticallyLowCount++;
            else if (status === "CRITICALLY HIGH") criticallyHighCount++;
            else if (status === "LOW") lowCount++;
            else if (status === "HIGH") highCount++;

            // Color-code the input field (skip DOM styling/dropdown clicks in read-only background fetcher)
            if (!_readOnly) {
                if (status === "CRITICALLY LOW" || status === "CRITICALLY HIGH") {
                    input.style.cssText += '; background-color: #dc3545 !important; color: white !important; font-weight: bold !important;';
                } else if (status === "LOW" || status === "HIGH") {
                    input.style.cssText += '; background-color: #ffc107 !important; color: black !important; font-weight: bold !important;';
                } else {
                    input.style.cssText += '; background-color: #28a745 !important; color: white !important;';
                }
            }

            // Build toast message
            if (status !== "NORMAL") {
                let displayStatus = status;
                if (status === "CRITICALLY HIGH") displayStatus = "Critically High";
                else if (status === "CRITICALLY LOW") displayStatus = "Critically Low";
                else if (status === "HIGH") displayStatus = "High";
                else if (status === "LOW") displayStatus = "Low";

                toastLogs.push(`❌ <strong>${paramName}</strong>: ${val} <span style="opacity: 0.8; font-size: 0.9em;">(${displayStatus})</span>`);
                currentTestValues[paramName] = `${val} (${displayStatus})`;

                // Try to set the flag/status dropdown for this parameter
                if (!_readOnly) setFlagDropdown(input, status, paramName);
            } else {
                toastLogs.push(`✅ <strong>${paramName}</strong>: ${val} <span style="opacity: 0.8; font-size: 0.9em;">(Normal)</span>`);
                currentTestValues[paramName] = `${val} (Normal)`;
                // The site keeps the previous report's status in this dropdown when the next report
                // has the same finding, so set Normal explicitly too.
                if (!_readOnly) setFlagDropdown(input, "NORMAL", paramName);
            }
        }

        // ---- Protein/Creatinine ratio rule: apply the ratio's status to every finding on the card ----
        if (_pcrMode) {
            if (_pcrRatio) {
                const S = _pcrRatio.status;
                const disp = { "CRITICALLY HIGH": "Critically High", "CRITICALLY LOW": "Critically Low", "HIGH": "High", "LOW": "Low", "NORMAL": "Normal" }[S] || S;
                lowCount = highCount = criticallyLowCount = criticallyHighCount = 0;
                if (S === "CRITICALLY LOW") criticallyLowCount = 1;
                else if (S === "CRITICALLY HIGH") criticallyHighCount = 1;
                else if (S === "LOW") lowCount = 1;
                else if (S === "HIGH") highCount = 1;
                const css = S.startsWith('CRITICALLY') ? '; background-color: #dc3545 !important; color: white !important; font-weight: bold !important;'
                    : (S === 'NORMAL' ? '; background-color: #28a745 !important; color: white !important;'
                        : '; background-color: #ffc107 !important; color: black !important; font-weight: bold !important;');
                toastLogs.length = 0;
                toastLogs.push(`📐 <strong>Protein/Creatinine ratio</strong>: ${_pcrRatio.val} (${disp}) — all findings set to ${disp}`);
                // set the dropdowns one after another (a custom dropdown can only be open one at a time)
                _pcrRows.forEach((r, i) => {
                    if (!_readOnly) r.input.style.cssText += css;
                    currentTestValues[r.label] = `${r.val} (${disp})`;
                    if (!_readOnly) setFlagDropdown(r.input, S, r.label); // queued one after another
                });
                window._miasExtraApproveDelay = _readOnly ? 0 : _pcrRows.length * 400; // let all dropdowns settle before auto-approve
                paramsFound = Math.max(paramsFound, 1);
                console.log(`📐 [MIAS] Ratio ${_pcrRatio.val} → ${disp}; set ${_pcrRows.length} finding(s) to ${disp}.`);
            } else {
                console.log('❓ [MIAS] Protein/Creatinine ratio report but the ratio value was not found — leaving for manual review.');
                logUnrecognisedParam('PCR report without ratio: ' + (_spec.title || ''), 'pcr ratio missing', []);
                lowCount = highCount = criticallyLowCount = criticallyHighCount = 0;
                paramsFound = 0;
            }
        }

        // ======================================================================
        // STRATEGY 2 FALLBACK: Text-scan if input-first found nothing
        // ======================================================================
        if (paramsFound === 0) {
            console.log(`📋 [vHealth Assistant] Input-first found no params. Trying text-scan fallback...`);

            const candidates = Array.from(document.querySelectorAll('div, section, main'));
            let bestContainer = document.body;
            let bestScore = 0;

            for (const el of candidates) {
                const rect = el.getBoundingClientRect();
                if (rect.width < 300 || rect.height < 200) continue;
                if (rect.left < 200) continue;

                const inputCount = el.querySelectorAll('input').length;
                const textLen = (el.innerText || '').length;
                const score = inputCount * 100 + textLen;

                if (score > bestScore && inputCount > 0) {
                    bestScore = score;
                    bestContainer = el;
                }
            }

            const textContent = bestContainer.innerText || "";
            const _strategy2Start = Date.now(); // Time-box: max 2 seconds for Strategy 2
            const _STRATEGY2_BUDGET_MS = 2000;

            for (const [paramName, rawRange] of Object.entries(testRanges)) {
                // Time-box check: abort if we've exceeded budget
                if (Date.now() - _strategy2Start > _STRATEGY2_BUDGET_MS) {
                    console.warn(`⏱️ [MIAS] Strategy 2 exceeded ${_STRATEGY2_BUDGET_MS}ms budget. Aborting scan.`);
                    break;
                }
                let range = resolveActiveRange(rawRange, demographics);
                if (range.display && range.min === undefined) continue;
                if (processedParams.has(paramName)) continue;
                if (!specimenAllows(paramName, _spec)) continue; // never grade urine with a serum range (or vice versa)
                if (!textContent.toUpperCase().includes(paramName.toUpperCase())) continue;

                const elements = Array.from(bestContainer.querySelectorAll('*:not(script):not(style):not(noscript)'))
                    .filter(el => {
                        if (el.children.length > 0) return false;
                        const text = el.textContent.trim().toUpperCase();
                        const target = paramName.toUpperCase();
                        const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        const regex = new RegExp(`(^|[^A-Z0-9_])${escaped}([^A-Z0-9_]|$)`);
                        if (!regex.test(text)) return false;
                        if (text.length > target.length + 60) return false;
                        return true;
                    });

                if (elements.length === 0) continue;

                const paramEl = elements[elements.length - 1];
                let cardEl = paramEl.parentElement;
                let bestInput = null;

                for (let d = 0; d < 15; d++) {
                    if (!cardEl || ['BODY', 'MAIN', 'HTML'].includes(cardEl.tagName)) break;
                    const inputs = Array.from(cardEl.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])'));
                    if (inputs.length > 0 && inputs.length <= 20) {
                        bestInput = inputs.find(el => el.tagName === 'INPUT') || inputs[0];
                        break;
                    }
                    cardEl = cardEl.parentElement;
                }

                if (!bestInput) continue;

                const valStr = bestInput.value;
                const _c2 = (valStr || '').match(/^\s*([<>]=?|≤|≥)\s*(\d+(?:[.,]\d+)?)/);
                if (!_c2 && isRangeLikeValue(valStr)) continue; // Same reference-range guard as Strategy 1.
                let val = _c2 ? parseFloat(_c2[2].replace(',', '.')) : (valStr ? parseFloat(valStr.trim().replace(/,(?=\d{1,2}\b)/, '.')) : NaN);
                if (_c2 && !isNaN(val)) val = (_c2[1][0] === '<' || _c2[1] === '≤') ? val * 0.999 : val * 1.001;
                // An empty / non-numeric result box is not a gradable parameter. Counting it used to
                // let auto-approve click Approve on a blank report, which the site rejects -> stuck.
                if (isNaN(val)) continue;

                processedParams.add(paramName);
                paramsFound++;

                if (!isNaN(val) && !range.manualReview && hasAnyLimit(range)) {
                    let status = gradeValue(range, val);
                    if (status === "CRITICALLY LOW") criticallyLowCount++;
                    else if (status === "CRITICALLY HIGH") criticallyHighCount++;
                    else if (status === "LOW") lowCount++;
                    else if (status === "HIGH") highCount++;

                    // Color-code
                    if (status === "CRITICALLY LOW" || status === "CRITICALLY HIGH") {
                        bestInput.style.cssText += '; background-color: #dc3545 !important; color: white !important; font-weight: bold !important;';
                    } else if (status === "LOW" || status === "HIGH") {
                        bestInput.style.cssText += '; background-color: #ffc107 !important; color: black !important; font-weight: bold !important;';
                    } else {
                        bestInput.style.cssText += '; background-color: #28a745 !important; color: white !important;';
                    }

                    if (status !== "NORMAL") {
                        let displayStatus = status;
                        if (status === "CRITICALLY HIGH") displayStatus = "Critically High";
                        else if (status === "CRITICALLY LOW") displayStatus = "Critically Low";
                        else if (status === "HIGH") displayStatus = "High";
                        else if (status === "LOW") displayStatus = "Low";
                        toastLogs.push(`❌ <strong>${paramName}</strong>: ${val} <span style="opacity: 0.8; font-size: 0.9em;">(${displayStatus})</span>`);
                        currentTestValues[paramName] = `${val} (${displayStatus})`;
                        setFlagDropdown(bestInput, status, paramName);
                    } else {
                        toastLogs.push(`✅ <strong>${paramName}</strong>: ${val} <span style="opacity: 0.8; font-size: 0.9em;">(Normal)</span>`);
                        currentTestValues[paramName] = `${val} (Normal)`;
                        setFlagDropdown(bestInput, "NORMAL", paramName);
                    }
                }
            }
        }

        // If still nothing, try clicking the "show report" button
        if (paramsFound === 0 && !isRetry) {
            const showReportBtnSelector = String.raw`body > div > div.app-background.min-h-screen > div > div.flex.flex-col.min-h-screen.lg\:h-dvh.lg\:overflow-hidden > main > div > div > div > div > div.space-y-4 > div > div.flex.h-\[calc\(100dvh-160px\)\].flex-col.overflow-hidden.rounded-2xl.border.border-slate-200.lg\:h-auto.lg\:max-h-\[calc\(100dvh-200px\)\] > div.min-h-0.flex-1.space-y-4.overflow-y-auto.px-4.py-4.sm\:px-5 > button`;
            const showReportBtn = document.querySelector(showReportBtnSelector);
            if (showReportBtn) {
                console.log("🖱️ [vHealth Assistant] Found show report button. Clicking to reveal parameters...");
                showReportBtn.click();
                await new Promise(r => setTimeout(r, 60)); // Reduced from 150ms — ultra-fast report detection
                return await analyzeAndSetGrade(true);
            }

            showMiasToast(`⚠️ No recognizable parameters found on screen.`, false);

            if (!window.miasAutomatedActionTriggered && sessionStorage.getItem('mias_auto_running') === 'true') {
                window.miasAutomatedActionTriggered = true;
                console.log(`⚠️ Skipping report because no recognizable parameters found.`);
                showMiasToast(`⚠️ Skipping Report (Unrecognized Test)...`, false);
                setTimeout(() => {
                    if (typeof window.miasMoveToNextPatient === 'function') {
                        window.miasMoveToNextPatient();
                    }
                }, 500); // Reduced from 1500ms — skip faster on unrecognized tests
            }
            return;
        }

        // ======================================================================
        // DETERMINE FINAL GRADE (ported from content.js lines 1165-1171)
        // ======================================================================
        finalGrade = "Normal"; // (declared above the try block so it survives past finally)
        if (criticallyHighCount > 0) finalGrade = "Critically High";
        else if (criticallyLowCount > 0) finalGrade = "Critically Low";
        else if (highCount > lowCount) finalGrade = "High";
        else if (lowCount > 0) finalGrade = "Low";

        console.log(`⏹️ [vHealth Assistant] Grade determined: "${finalGrade}" (CritHigh:${criticallyHighCount} CritLow:${criticallyLowCount} High:${highCount} Low:${lowCount}).`);

        // Show results toast
        const gradeColor = finalGrade === "Normal" ? "#28a745" : (finalGrade.includes("Critically") ? "#dc3545" : "#ffc107");
        const gradeTextColor = finalGrade === "Normal" ? "white" : (finalGrade.includes("Critically") ? "white" : "black");
        const gradeHTML = `<div style="margin-bottom:8px; padding:6px 12px; background:${gradeColor}; color:${gradeTextColor}; border-radius:6px; text-align:center; font-size:1.1em;"><strong>Grade: ${finalGrade}</strong></div>`;

        // Check if we should execute automated action
        if (!window.miasAutomatedActionTriggered && sessionStorage.getItem('mias_auto_running') === 'true') {
            if (finalGrade === "Normal" || finalGrade === "High" || finalGrade === "Low") {
                // [NO AUTO-APPROVE BUILD] never clicks Approve; the user approves manually.
                window.miasAutomatedActionTriggered = true;
                showMiasToast(`✋ Grade set to ${finalGrade}. Check and approve manually.`, true);
            } else if (finalGrade === "Critically High" || finalGrade === "Critically Low") {
                window.miasAutomatedActionTriggered = true;
                console.log(`⚠️ Skipping critical report because grade is "${finalGrade}"`);
                showMiasToast(`⚠️ Skipping Critical Report (${finalGrade})...`, false);
                setTimeout(() => {
                    if (typeof window.miasMoveToNextPatient === 'function') {
                        window.miasMoveToNextPatient();
                    }
                }, 500); // Reduced from 1500ms — skip faster
            }
        }
    } catch (err) {
        // FIXED: Uncaught exceptions silently killed the chain
        console.error("❌ [MIAS] Uncaught error in analyzeAndSetGrade:", err);
        if (!window.miasAutomatedActionTriggered && sessionStorage.getItem('mias_auto_running') === 'true') {
            window.miasAutomatedActionTriggered = true;
            showMiasToast(`⚠️ Skipping (Error: ${err.message})...`, false);
            setTimeout(() => {
                if (typeof window.miasMoveToNextPatient === 'function') {
                    window.miasMoveToNextPatient();
                }
            }, 500); // Reduced from 1500ms — skip faster on errors
        }
    } finally {
        _miasIsAnalyzing = false; // Release re-entrancy guard
    }

    // Extract patient details from the left pane's active button or right pane header
    let patientName = "Unknown Patient";
    let patientId = "";
    let testProfile = "";
    const activePatientBtn = document.querySelector('button[aria-pressed="true"]');
    if (activePatientBtn) {
        const textParts = _miasBtnLines(activePatientBtn);
        const idIndex = textParts.findIndex(t => /\d{10,}/.test(t));
        if (idIndex !== -1) {
            const match = textParts[idIndex].match(/(.*?)[-·\s]+(\d{10,})/);
            if (match) {
                patientName = match[1].trim();
                patientId = match[2];
            } else {
                patientName = textParts[idIndex].replace(/\d{10,}/, '').replace(/[-·]/g, '').trim();
                patientId = textParts[idIndex].match(/\d{10,}/)[0];
            }
            testProfile = textParts[0];
        } else if (textParts.length > 0) {
            patientName = textParts[0];
        }
    } else {
        // Try getting from header in right pane
        const headerH2 = document.querySelector('main h2');
        if (headerH2) {
            testProfile = headerH2.textContent.trim();
            const subHeader = headerH2.nextElementSibling;
            if (subHeader) {
                const textContent = subHeader.textContent.trim();
                const match = textContent.match(/(.*?)[-·\s]+(\d{10,})/);
                if (match) {
                    patientName = match[1].trim();
                    patientId = match[2];
                } else {
                    patientName = textContent;
                }
            }
        }
    }

    // Extract faculty name using the provided selector (skip heavy DOM scan in readOnly background mode)
    let facultyName = "Default Faculty";
    if (!_readOnly) {
        try {
            const facultySpan = document.querySelector('body > div:nth-child(1) > div.app-background.min-h-screen > div > div.flex.flex-col.min-h-screen.lg\\:h-dvh.lg\\:overflow-hidden > nav > div.flex.items-center.justify-end.gap-2.svelte-1ps99rp > span');
            if (facultySpan) {
                facultyName = facultySpan.textContent.replace(/^By\s+/i, '').trim() || "Default Faculty";
            } else {
                // Fallback: look for "By [Name]" in the tags
                const tags = Array.from(document.querySelectorAll('span, div')).find(el => el.textContent.trim().startsWith('By '));
                if (tags) {
                    facultyName = tags.textContent.replace(/^By\s+/i, '').trim();
                }
            }
        } catch (e) {
            console.error("Error extracting faculty name:", e);
        }
    }

    // Save to global state for when Approve is clicked
    currentAnalysisData = {
        patientName,
        patientId,
        testProfile,
        facultyName,
        grade: finalGrade,
        values: currentTestValues,
        at: Date.now()
    };
    if (!_readOnly) console.log("💾 [vHealth Assistant] Stored analysis data:", currentAnalysisData);

    if (_readOnly) return;

    // Find unrecognized inputs and inject Add Range button
    const remainingInputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])'));
    remainingInputs.forEach(input => {
        if (!processedInputs.has(input) && input.offsetParent !== null) {
            if (input.nextElementSibling && input.nextElementSibling.classList.contains('mias-add-range-btn')) return;

            let cardEl = input.parentElement;
            let paramNameGuess = "Unknown Parameter";
            for (let d = 0; d < 5; d++) {
                if (!cardEl || ['BODY', 'MAIN', 'HTML'].includes(cardEl.tagName)) break;
                let text = cardEl.innerText || "";
                text = text.replace(input.value, '').trim().split('\n')[0];
                if (text && text.length > 2 && text.length < 50) {
                    paramNameGuess = text;
                    break;
                }
                cardEl = cardEl.parentElement;
            }

            // Save unknown test for user review
            if (paramNameGuess !== "Unknown Parameter") {
                saveUnknownTest(paramNameGuess);
            }

            const addBtn = document.createElement('button');
            addBtn.innerHTML = '➕';
            addBtn.className = 'mias-add-range-btn';
            addBtn.title = 'Add Reference Range';
            Object.assign(addBtn.style, {
                marginLeft: '8px', cursor: 'pointer', background: '#3b82f6', color: 'white', border: 'none', borderRadius: '4px', padding: '2px 6px', fontSize: '10px'
            });
            addBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                openAddRangeModal(paramNameGuess);
            };
            if (input.parentNode) {
                input.parentNode.insertBefore(addBtn, input.nextSibling);
            }
        }
    });
}


// ---- Status dropdown (custom button + popover) ----
// Only one list can be open at a time and every finding's own Status button also reads
// "High"/"Normal", so changes run strictly one after another, and only entries that APPEARED
// after opening this finding's list count as options. Otherwise one finding's status could be
// written to another finding.
let _miasStatusQueue = Promise.resolve();
let _miasStatusPending = 0;
const _miasStatusBusy = () => _miasStatusPending > 0;
function _miasQueueStatus(job) {
    _miasStatusPending++;
    _miasStatusQueue = _miasStatusQueue.then(job)
        .catch(e => { console.warn('[MIAS] Status change failed:', e); return false; })
        .finally(() => { _miasStatusPending--; });
    return _miasStatusQueue;
}
const _miasStatusText = (el) => String((el && el.textContent) || '').replace(/\s+/g, ' ').trim().toLowerCase();

// Visible elements that could be a status option right now (never a finding's own Status
// button, a report in the list, or anything inside the MIAS panel).
function _miasStatusEntries() {
    const WORD = /^(normal|high|low|critically high|critically low)$/;
    return Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], li, button, div, span, p, a')).filter(o => {
        if (o.children.length && !/^(LI|BUTTON|A)$/.test(o.tagName) && !o.hasAttribute('role')) return false;
        if (!WORD.test(_miasStatusText(o))) return false;
        if (o.closest('[aria-label$=" status"], button[aria-pressed], #mias-pv')) return false;
        return o.offsetParent !== null;
    });
}

// Picks `status` in the list opened by getTrigger(). stillValid() must stay true: it turns
// false when another report is opened meanwhile, and then nothing more is clicked.
async function _miasPickStatus(getTrigger, status, stillValid, wait) {
    const want = String(status).trim().toLowerCase();
    const isSet = () => _miasStatusText(getTrigger()) === want;
    for (let attempt = 0; attempt < 3; attempt++) {
        if (!stillValid()) return false;
        const trigger = getTrigger();
        if (!trigger) return false;
        if (isSet()) return true;
        const before = new Set(_miasStatusEntries());
        const fresh = () => _miasStatusEntries().filter(o => !before.has(o) && o !== trigger && !trigger.contains(o));
        trigger.click();
        let opt = null;
        for (let i = 0; i < 25 && !opt; i++) {
            await wait(20);
            if (!stillValid()) return false;
            opt = fresh().filter(o => _miasStatusText(o) === want).pop() || null;
        }
        if (opt) {
            (opt.closest('[role="option"], [role="menuitem"], [role="menuitemradio"], li, button') || opt).click();
            for (let i = 0; i < 15; i++) {
                await wait(15);
                if (!stillValid()) return false;
                if (isSet()) return true;
            }
        }
        // Close only our own list, with its own button: a page-wide Escape could close the
        // dashboard's Lab Results dialog.
        if (fresh().length) { const t = getTrigger(); if (t) t.click(); }
        await wait(40);
    }
    return stillValid() && isSet();
}

/**
 * Helper: set the Status control (Normal / High / Low / Critically ...) that belongs to THIS
 * result input. Works with a native <select>, a text input, or a custom dropdown (click the
 * trigger, then click the option). Scoped to the input's own finding row so multi-finding
 * cards never change another parameter's status.
 */
function _isResultInput(i) {
    if (i.closest('nav') || i.closest('header')) return false;
    return !/\b(reference|range|units?|status|flag|remarks?|comments?|notes?)\s*$/i.test(i.getAttribute('aria-label') || '');
}

function _findingRow(input) {
    let el = input.parentElement, row = input.parentElement;
    for (let d = 0; d < 10 && el && !['BODY', 'MAIN', 'HTML'].includes(el.tagName); d++) {
        const n = Array.from(el.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])')).filter(_isResultInput).length;
        if (n > 1) break;
        row = el;
        el = el.parentElement;
    }
    return row;
}

function setFlagDropdown(input, status, paramName) {
    const map = { "CRITICALLY HIGH": "Critically High", "CRITICALLY LOW": "Critically Low", "HIGH": "High", "LOW": "Low", "NORMAL": "Normal" };
    const displayStatus = map[status] || status;
    const want = displayStatus.toLowerCase();
    const row = _findingRow(input);
    if (!row) return;

    const fire = (el) => ['input', 'change', 'blur'].forEach(t => el.dispatchEvent(new Event(t, { bubbles: true })));

    // 1) native <select> in this row
    const sel = Array.from(row.querySelectorAll('select')).find(sl => Array.from(sl.options).some(o => /normal|high|low/i.test(o.text)));
    if (sel) {
        const opts = Array.from(sel.options);
        const match = opts.find(o => o.text.trim().toLowerCase() === want || o.value.trim().toLowerCase() === want)
            || opts.find(o => o.text.toLowerCase().includes(want));
        if (match) {
            const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
            setter ? setter.call(sel, match.value) : (sel.value = match.value);
            fire(sel);
            const customLabel = row.querySelector('.mias-select-trigger-label');
            if (customLabel) customLabel.textContent = match.text;
            console.log(`✅ [MIAS] Status for ${paramName} -> ${displayStatus}`);
            return;
        }
    }

    // 2) status text input
    const statusInput = Array.from(row.querySelectorAll('input')).find(i => i !== input && !i.disabled && /status|flag/i.test(i.getAttribute('aria-label') || ''));
    if (statusInput) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        setter ? setter.call(statusInput, displayStatus) : (statusInput.value = displayStatus);
        fire(statusInput);
        console.log(`✅ [MIAS] Status for ${paramName} -> ${displayStatus}`);
        return;
    }

    // 3) custom dropdown: queued, so findings on the same card never use each other's list
    const isStatusWord = (t) => /^(normal|high|low|critically high|critically low|critical)$/i.test(t.trim());
    const getTrigger = () => {
        const r = _findingRow(input);
        if (!r) return null;
        return r.querySelector('button[aria-label$=" status"], [role="combobox"][aria-label$=" status"]')
            || Array.from(r.querySelectorAll('[role="combobox"], button, [role="button"], [aria-haspopup]')).find(el => isStatusWord(el.textContent || ''))
            || Array.from(r.querySelectorAll('[aria-haspopup], [role="combobox"]')).pop() || null;
    };
    if (!getTrigger()) { console.warn(`⚠️ [MIAS] No status control found for ${paramName}`); return; }
    const reportKey = getReportKey().key, valueAtStart = input.value;
    const stillValid = () => input.isConnected && input.value === valueAtStart && getReportKey().key === reportKey;
    _miasQueueStatus(() => _miasPickStatus(getTrigger, displayStatus, stillValid, (ms) => new Promise(r => setTimeout(r, ms)))).then(ok => {
        if (ok) console.log(`✅ [MIAS] Status for ${paramName} -> ${displayStatus}`);
        else if (stillValid()) {
            console.warn(`⚠️ [MIAS] Could not set status "${displayStatus}" for ${paramName}`);
            showMiasToast(`⚠️ Status of ${paramName} could not be set to ${displayStatus}. Set it by hand.`, false);
        }
    });
}


// ==================================================================================
// ASSISTANT MODE TRIGGER — Watches for patient selection changes
// ==================================================================================

/**
 * Injects a floating "Analyze" button and sets up a MutationObserver
 * to auto-analyze when the right pane content changes.
 */
function initManualMode() {
    if (window.miasInitialized) return;
    window.miasInitialized = true;
    console.log("🩺 [MIAS] Assistant Mode initialized on vHealth. Grade will be auto-selected, user must approve.");

    // Inject floating analyze button has been removed per user request

    // Inject location status indicator (skip in background fetcher iframe)
    if (!_MIAS_IS_FETCHER && !document.getElementById('mias-location-badge')) {
        const badge = document.createElement('div');
        badge.id = 'mias-location-badge';
        badge.innerHTML = '📍 Location Spoofed';
        badge.title = 'Drag to move';
        Object.assign(badge.style, {
            position: 'fixed',
            top: '10px',
            right: '10px',
            zIndex: '999999',
            padding: '6px 14px',
            backgroundColor: 'rgba(34, 197, 94, 0.9)',
            color: '#fff',
            borderRadius: '20px',
            fontSize: '11px',
            fontWeight: '600',
            fontFamily: 'system-ui, -apple-system, sans-serif',
            boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
            backdropFilter: 'blur(4px)'
        });
        document.body.appendChild(badge);
        _miasMakeDraggable(badge, { storageKey: 'mias_pos_loc_badge' });
    }

    // Store globally so the persistent observer can restore them if the DOM is wiped
    window.miasElements = {
        badge: document.getElementById('mias-location-badge')
    };

    // Auto-analyze when a patient button is clicked (skip when Patient View or background fetcher drives the card)
    document.addEventListener('click', (e) => {
        if (_MIAS_IS_FETCHER || window.__miasPvActive) return;
        const patientBtn = e.target.closest('button[aria-pressed]');
        if (patientBtn) {
            window.miasAutomatedActionTriggered = false; // Reset trigger flag
            console.log("🖱️ [vHealth Assistant] Patient selected. Polling for report load...");
            let attempts = 0;
            const poller = setInterval(() => {
                attempts++;
                // Stop polling if we see inputs, or if we've tried for ~1.5 seconds (100 attempts @ 15ms)
                if (document.querySelector('input[type="text"], input[type="number"]') || attempts > 100) {
                    clearInterval(poller);
                    analyzeAndSetGrade();
                }
            }, 15); // Reduced from 50ms — ultra-fast report detection
            return;
        }
    });

    // === BATCH PAGINATION CONFIG ===
    const MIAS_BATCH_SIZE = 20;

    function _getMiasBatchCount() {
        return parseInt(sessionStorage.getItem('mias_batch_count') || '0', 10);
    }
    function _setMiasBatchCount(n) {
        sessionStorage.setItem('mias_batch_count', String(n));
    }
    function _getMiasBatchNum() {
        return parseInt(sessionStorage.getItem('mias_batch_num') || '1', 10);
    }
    function _getMiasTotalProcessed() {
        return parseInt(sessionStorage.getItem('mias_total_processed') || '0', 10);
    }
    function _resetMiasBatchTracking() {
        sessionStorage.setItem('mias_batch_count', '0');
        sessionStorage.setItem('mias_batch_num', '1');
        sessionStorage.setItem('mias_total_processed', '0');
    }

    function _updateProgressIndicator() {
        let indicator = document.getElementById('mias-progress-indicator');
        if (sessionStorage.getItem('mias_auto_running') !== 'true') {
            if (indicator) indicator.style.display = 'none';
            return;
        }
        if (!indicator) {
            indicator = document.createElement('div');
            indicator.id = 'mias-progress-indicator';
            Object.assign(indicator.style, {
                position: 'fixed',
                top: '10px',
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: '10006',
                padding: '8px 18px',
                backgroundColor: 'rgba(30, 58, 138, 0.92)',
                color: '#fff',
                borderRadius: '24px',
                fontSize: '12px',
                fontWeight: '600',
                fontFamily: 'system-ui, -apple-system, sans-serif',
                boxShadow: '0 4px 12px rgba(0,0,0,0.25)',
                backdropFilter: 'blur(6px)',
                transition: 'opacity 0.3s'
            });
            document.body.appendChild(indicator);
            _miasMakeDraggable(indicator, { storageKey: 'mias_pos_progress' });
        }
        indicator.style.display = 'block';
        const batchCount = _getMiasBatchCount();
        const batchNum = _getMiasBatchNum();
        const totalProcessed = _getMiasTotalProcessed();
        const allBtns = document.querySelectorAll('button[aria-pressed]').length;
        const _rk = getReportKey();
        const _cur = _rk.title ? ` &nbsp;|&nbsp; 📄 ${_rk.title}` : '';
        const _pct = sessionStorage.getItem('mias_tab_pct');
        const _lim = parseInt(sessionStorage.getItem('mias_tab_limit') || '0', 10);
        if (_pct !== null && _lim > 0) {
            indicator.innerHTML = `⚡ Window from <b>${_pct}%</b> &nbsp;|&nbsp; Slice: <b>${totalProcessed}/${_lim}</b> &nbsp;|&nbsp; Left in list: ${allBtns}${_cur}`;
        } else {
            indicator.innerHTML = `⚡ Processing: <b>${batchCount}/${MIAS_BATCH_SIZE}</b> &nbsp;|&nbsp; Batch ${batchNum} &nbsp;|&nbsp; Total: ${totalProcessed}/${allBtns}${_cur}`;
        }
    }

    // Stable identity of a list row: test name + the "Patient· ID" line (ignores NORMAL / Viewed badges).
    function _btnKey(b) {
        const lines = (b.innerText || '').split('\n').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
        const idLine = lines.find(l => /\d{10,}/.test(l));
        return lines.length && idLine ? lines[0] + ' | ' + idLine : '';
    }
    function _getSkippedKeys() {
        try { return JSON.parse(sessionStorage.getItem('mias_skipped_keys') || '[]'); } catch (e) { return []; }
    }
    function _setSkippedKeys(a) {
        try { sessionStorage.setItem('mias_skipped_keys', JSON.stringify(a.slice(-1000))); } catch (e) { }
    }
    window._miasClearSkipped = () => sessionStorage.removeItem('mias_skipped_keys');
    window._miasBtnKey = _btnKey;

    function moveToNextPatient(noCount) {
        window._miasLastActionTime = Date.now();
        window.miasAutomatedActionTriggered = false; // Reset for the next patient

        // === OFFSET-TAB SLICE LIMIT (set by the popup's multi-tab launcher) ===
        const _tabLimit = parseInt(sessionStorage.getItem('mias_tab_limit') || '0', 10);
        if (_tabLimit > 0 && _getMiasTotalProcessed() >= _tabLimit) {
            sessionStorage.setItem('mias_total_processed', '0');
            sessionStorage.setItem('mias_batch_count', '0');
            if (sessionStorage.getItem('mias_tab_continue') === 'true') {
                // Approved rows leave the list, so reloading and using the same offset yields the next fresh slice.
                showMiasToast('Slice done. Loading next slice...', true);
                setTimeout(() => location.reload(), 1500);
            } else {
                sessionStorage.setItem('mias_auto_running', 'false');
                showMiasToast('Slice of ' + _tabLimit + ' done. Stopped.', true);
                _updateProgressIndicator();
            }
            return;
        }

        // === BATCH PAGINATION CHECK === (a jump over an already-skipped row is not a new report)
        const _inc = noCount ? 0 : 1;
        const batchCount = _getMiasBatchCount() + _inc;
        const totalProcessed = _getMiasTotalProcessed() + _inc;
        _setMiasBatchCount(batchCount);
        sessionStorage.setItem('mias_total_processed', String(totalProcessed));
        _updateProgressIndicator();

        if (batchCount >= MIAS_BATCH_SIZE) {
            // Batch complete — log progress and continue automatically into the next batch
            // instead of pausing and waiting for the user to press 'n'.
            const batchNum = _getMiasBatchNum();
            sessionStorage.setItem('mias_batch_count', '0');
            sessionStorage.setItem('mias_batch_num', String(batchNum + 1));
            const allBtns = document.querySelectorAll('button[aria-pressed]').length;
            console.log(`📦 [MIAS] Batch ${batchNum} complete (${totalProcessed}/${allBtns}). Auto-continuing to next batch...`);
            showMiasToast(`✅ Batch ${batchNum} complete (${totalProcessed}/${allBtns}). Continuing automatically...`, true);
            _updateProgressIndicator();
            // Fall through to advance to the next patient below instead of stopping.
        }

        // Reports that were skipped (critical / unrecognised / rejected) stay in the pending list.
        // Remember them so we never loop back onto them; only untouched reports are visited.
        const currentActiveBtn = document.querySelector('button[aria-pressed="true"]');
        const allPatientBtns = Array.from(document.querySelectorAll('button[aria-pressed]'));
        const activeIndex = allPatientBtns.findIndex(b => b === currentActiveBtn);
        const skipped = _getSkippedKeys();
        if (currentActiveBtn) {
            const k = _btnKey(currentActiveBtn);
            if (k && !skipped.includes(k)) { skipped.push(k); _setSkippedKeys(skipped); }
        }
        const isFresh = (b) => { const k = _btnKey(b); return !k || !skipped.includes(k); };
        let target = null;
        for (let i = activeIndex + 1; i < allPatientBtns.length; i++) {
            if (isFresh(allPatientBtns[i])) { target = allPatientBtns[i]; break; }
        }
        if (!target) { // approved rows leave the list, so an unvisited one can sit above the current row
            for (let i = 0; i < Math.max(activeIndex, 0); i++) {
                if (isFresh(allPatientBtns[i])) { target = allPatientBtns[i]; break; }
            }
        }

        if (target) {
            console.log("✅ [vHealth Assistant] Moving to next patient...");
            target.click();
        } else {
            const left = allPatientBtns.length;
            console.log(`🎉 [vHealth Assistant] Done. ${left} report(s) left in the list were skipped (critical / unrecognised) for manual review.`);
            sessionStorage.setItem('mias_auto_running', 'false');
            showMiasToast(left ? `🎉 Done. ${left} skipped report(s) left for manual review.` : '🎉 All patients processed!', true);
            _updateProgressIndicator();
        }
    }

    // Bind to window so it is accessible from the global analyzeAndSetGrade scope
    window.miasMoveToNextPatient = moveToNextPatient;
    window._updateMiasProgress = _updateProgressIndicator;

    // WATCHDOG: if auto mode makes no progress for a while (approve rejected, page never
    // reloaded, lock left set), skip to the next report instead of hanging forever.
    const MIAS_STUCK_MS = 12000;
    setInterval(() => {
        if (sessionStorage.getItem('mias_auto_running') !== 'true') return;
        if (_miasIsAnalyzing) return;
        if (Date.now() - (window._miasLastActionTime || 0) < MIAS_STUCK_MS) return;
        console.warn('⏱️ [MIAS] No progress for ' + (MIAS_STUCK_MS / 1000) + 's — skipping to next report.');
        const _act = () => { const x = document.querySelector('button[aria-pressed="true"]'); return x ? x.innerText : ''; };
        const _before = _act();
        try { showMiasToast('⏱️ Report stuck — skipping to next...', false); } catch (e) { }
        try { moveToNextPatient(); } catch (e) { console.error('❌ [MIAS] watchdog move failed:', e); }
        // If the list click changed nothing, fall back to the page's own "Skip / Next" button.
        setTimeout(() => {
            if (_act() !== _before) return;
            const skip = Array.from(document.querySelectorAll('button')).find(b => /skip\s*\/?\s*next/i.test(b.textContent || ''));
            if (skip) {
                console.warn('⏭️ [MIAS] Watchdog: using Skip / Next button.');
                window.miasAutomatedActionTriggered = false;
                skip.click();
            } else {
                console.warn('⚠️ [MIAS] Watchdog: no next report to move to. State:', { before: _before, listBtns: document.querySelectorAll('button[aria-pressed]').length });
            }
        }, 1500);
    }, 3000);

    // =====================================================================
    // APPROVE CLICK HANDLER — Auto-move to next report
    // =====================================================================
    document.addEventListener('click', (e) => {
        const btn = e.target.closest('button, [role="button"], a, div');
        if (btn) {
            // Check if it's the styled approve button OR contains the word approve
            const isApproveBtn = btn.hasAttribute('data-mias-styled') ||
                (btn.textContent || '').toLowerCase().includes('approve') ||
                (btn.textContent || '').toLowerCase().includes('submit');

            if (isApproveBtn) {
                if (!window.lastApproveClick || (Date.now() - window.lastApproveClick) > 2000) {
                    window.lastApproveClick = Date.now();
                    console.log("✅ [MIAS] Approve clicked! Waiting for page to natively load next report...");
                    // We wait for the native site to load the next report, but verify it actually did.
                    if (sessionStorage.getItem('mias_auto_running') === 'true') {
                        const snap = () => {
                            const act = document.querySelector('button[aria-pressed="true"]');
                            return document.querySelectorAll('button[aria-pressed]').length + '|' + (act ? act.innerText : '');
                        };
                        const before = snap();
                        const clickTime = Date.now();
                        window._miasLastActionTime = clickTime;
                        setTimeout(() => {
                            if (sessionStorage.getItem('mias_auto_running') !== 'true' || _miasIsAnalyzing) return;
                            if (snap() === before) {
                                console.warn('⚠️ [MIAS] Approve had no effect — skipping to next report.');
                                showMiasToast('⚠️ Approve not accepted — skipping...', false);
                                moveToNextPatient();
                            } else if (window._miasLastActionTime === clickTime) {
                                // Next report loaded but nothing analyzed it — kick it off.
                                window.miasAutomatedActionTriggered = false;
                                window._miasLastActionTime = Date.now();
                                analyzeAndSetGrade();
                            }
                        }, 3000);
                    }
                }
            }
        }
    }, true);

    // Function to visually style the native Approve button (with caching to avoid rescanning)
    let _lastStyledCount = 0;
    function styleNativeApproveButton() {
        // Quick check: if button count hasn't changed and we already styled, skip the scan
        const allButtons = document.querySelectorAll('button');
        if (allButtons.length === _lastStyledCount && document.querySelector('button[data-mias-styled]')) return;
        _lastStyledCount = allButtons.length;

        for (const btn of allButtons) {
            if (btn.closest('#mias-pv')) continue; // the patient view's own buttons
            if (!btn.hasAttribute('data-mias-styled')) {
                const text = (btn.textContent || btn.innerText || '').toLowerCase();
                if (text.includes('approve') || text.includes('submit')) {
                    btn.setAttribute('data-mias-styled', 'true');
                    btn.style.boxShadow = "0 0 10px #3b82f6"; // Add a blue glow

                    // Modify its text so the user knows MIAS is controlling it
                    if (btn.childNodes.length > 0) {
                        let textChanged = false;
                        for (const child of btn.childNodes) {
                            if (child.nodeType === 3 && child.textContent.toLowerCase().includes('approve')) {
                                child.textContent = '⚡ MIAS Approve & Next';
                                textChanged = true;
                            }
                        }
                        if (!textChanged) btn.innerHTML = '⚡ MIAS Approve & Next';
                    } else {
                        btn.innerHTML = '⚡ MIAS Approve & Next';
                    }
                    console.log("💉 [MIAS] Styled native Approve button!");
                }
            }
        }
    }


    // Listen for manual value changes to trigger re-analysis (debounced)
    const _debouncedInputAnalyze = _miasDebounce(() => {
        console.log("🔄 [vHealth Assistant] Value changed manually. Re-analyzing...");
        analyzeAndSetGrade();
    }, 250); // Reduced from 600ms — faster re-analysis on manual edits

    document.addEventListener('input', (e) => {
        if (!e.isTrusted) return; // Prevent infinite loop from our own script events
        if (e.target.matches('input[type="text"], input[type="number"], select')) {
            _debouncedInputAnalyze();
        }
    });


    // Watch for DOM changes in the main content area to re-analyze
    // PERFORMANCE: Skip completely when background fetcher or Patient View is driving the site card
    const _throttledContentCheck = _miasThrottle(() => {
        if (_MIAS_IS_FETCHER || window.__miasPvActive) return;
        // Only re-scan for approve button if not in auto mode (avoid needless DOM scans)
        if (sessionStorage.getItem('mias_auto_running') !== 'true') {
            styleNativeApproveButton();
        }

        const inputs = document.querySelectorAll('input[type="text"], input[type="number"]');
        if (inputs.length > 0) {
            // Include the selected report's identity so a report with EMPTY inputs still counts as a change
            // (otherwise it was never analyzed and auto mode sat idle until the watchdog fired).
            const _activeBtn = document.querySelector('button[aria-pressed="true"]');
            const currentContent = (_activeBtn ? _activeBtn.textContent : '') + '##' + Array.from(inputs).map(i => i.value).join('|');
            if (currentContent !== lastPaneContent && currentContent.length > 5) {
                lastPaneContent = currentContent;
                if (paneObserverInterval) clearTimeout(paneObserverInterval);
                paneObserverInterval = setTimeout(() => {
                    if (_MIAS_IS_FETCHER || window.__miasPvActive) return;
                    console.log("🔄 [vHealth Assistant] Content change detected. Re-analyzing...");
                    window.miasAutomatedActionTriggered = false; // Reset trigger so auto-approve can fire again for the new report
                    analyzeAndSetGrade();
                }, 40);
            }
        }
    }, 250);

    const contentObserver = new MutationObserver(_throttledContentCheck);

    // Start observing once we find the main content area (not needed in background fetcher)
    const startObserving = () => {
        if (_MIAS_IS_FETCHER) return;
        const mainContent = document.querySelector('main') || document.querySelector('[role="main"]') || document.body;
        contentObserver.observe(mainContent, { childList: true, subtree: true });
    };

    if (document.readyState === 'complete') {
        startObserving();
    } else {
        window.addEventListener('load', startObserving);
    }
}

function addAutoApproveToggleButton() {
    if (document.getElementById('btn-auto-approve-toggle')) return;

    const btn = document.createElement('button');
    btn.id = 'btn-auto-approve-toggle';

    function updateBtnState() {
        const isAuto = sessionStorage.getItem('mias_auto_running') === 'true';
        if (isAuto) {
            const _p = sessionStorage.getItem('mias_tab_pct');
            btn.innerHTML = _p !== null ? `⏹️ Stop (from ${_p}%)` : "⏹️ Stop Auto Approve";
            btn.style.backgroundColor = '#dc3545';
        } else {
            const _p2 = sessionStorage.getItem('mias_tab_pct');
            btn.innerHTML = _p2 !== null ? `▶️ Start Auto Approve (from ${_p2}%)` : "▶️ Start Auto Approve";
            btn.style.backgroundColor = '#28a745';
        }
    }

    Object.assign(btn.style, {
        position: 'fixed',
        bottom: '60px',
        right: '10px',
        zIndex: '10005',
        color: 'white',
        border: 'none',
        padding: '8px 12px',
        borderRadius: '50px',
        boxShadow: '0 2px 5px rgba(0,0,0,0.3)',
        cursor: 'pointer',
        fontWeight: 'bold',
        fontSize: '12px',
        opacity: '0.9',
        transition: 'opacity 0.3s, background-color 0.3s'
    });

    updateBtnState();
    btn.onmouseover = () => btn.style.opacity = '1';
    btn.onmouseout = () => btn.style.opacity = '0.9';

    btn.onclick = (e) => {
        e.preventDefault();
        const isAuto = sessionStorage.getItem('mias_auto_running') === 'true';
        if (isAuto) {
            sessionStorage.setItem('mias_auto_running', 'false');
            if (typeof showMiasToast === 'function') showMiasToast('🤖 Auto-run STOPPED', false);
            console.log("⏹️ Auto-run stopped by floating button.");
        } else {
            sessionStorage.setItem('mias_auto_running', 'false'); // assistant build
            // Reset batch tracking on fresh start
            sessionStorage.setItem('mias_batch_count', '0');
            if (window._miasClearSkipped) window._miasClearSkipped(); // fresh run: re-visit previously skipped reports
            window.miasAutomatedActionTriggered = false;
            console.log("▶️ Auto-run started by floating button.");
            if (typeof window.miasMoveToNextPatient === 'function') {
                window.miasMoveToNextPatient();
            }
        }
        updateBtnState();
        if (typeof window._updateMiasProgress === 'function') window._updateMiasProgress();
    };

    document.body.appendChild(btn);
    _miasMakeDraggable(btn, { storageKey: 'mias_pos_auto_btn' });
    setInterval(updateBtnState, 1000);
}
// addAutoApproveToggleButton(); // removed in no-auto-approve build

// ==================================================================================
// KEYBOARD SHORTCUTS (ported from content.js)
// ==================================================================================
document.addEventListener('keydown', (event) => {
    if (event.target && event.target.matches && event.target.matches('input, textarea, [contenteditable]')) return;

    const key = event.key.toLowerCase();

    if (key === 'a') {
        // 'a' = Run analysis
        event.preventDefault();
        window.miasAutomatedActionTriggered = false;
        analyzeAndSetGrade();
    } else if (key === ' ' || event.code === 'Space') {
        // Space = Approve
        event.preventDefault();

        // Find the visible, enabled approve button (prefer styled / "Approve & Next", ignore "Approved" tabs)
        const visibleBtns = Array.from(document.querySelectorAll('button')).filter(b => !b.closest('#mias-pv') && !b.disabled && b.offsetParent !== null);
        let approveBtn = visibleBtns.find(b => b.hasAttribute('data-mias-styled')) ||
            visibleBtns.find(b => /approve\s*&\s*next|mias approve/i.test(b.textContent || b.innerText || '')) ||
            visibleBtns.find(b => {
                const text = (b.textContent || b.innerText || '').trim().toLowerCase();
                return (text.includes('approve') && !/\bapproved\b/.test(text)) || text.includes('submit');
            });

        if (approveBtn) {
            console.log("✅ [vHealth Assistant] Spacebar pressed to approve.");
            approveBtn.click();
        } else {
            console.log("⚠️ [vHealth Assistant] Approve button not found.");
        }
    } else if (key === 'n') {
        // 'n' = go to the next report ONCE (assistant build: never starts auto-run)
        event.preventDefault();
        sessionStorage.setItem('mias_auto_running', 'false');
        sessionStorage.setItem('mias_batch_count', '0'); // Reset per-batch counter for new batch
        window.miasAutomatedActionTriggered = false;
        if (typeof window.miasMoveToNextPatient === 'function') {
            window.miasMoveToNextPatient();
        }
    } else if (key === 's') {
        // 's' = Stop auto-run
        event.preventDefault();
        sessionStorage.setItem('mias_auto_running', 'false');
        showMiasToast('🤖 Auto-run STOPPED', false);
        console.log("⏹️ Auto-run stopped by user keypress.");
        if (typeof window._updateMiasProgress === 'function') window._updateMiasProgress();
    } else if (key === 'c') {
        // 'c' = Case record extraction and matching
        event.preventDefault();
        if (window.location.href.includes('type=case-records')) {
            handleCaseRecordMatch();
        } else {
            showMiasToast('⚠️ Case records only', false);
        }
    }
});

// ==================================================================================
// CASE RECORD ICD MATCHING
// ==================================================================================
function handleCaseRecordMatch() {
    console.log("🔍 [MIAS] Extracting case record info...");

    // Find PID from the active card (looks for the 12-digit number in paragraph tag)
    // Looking at DOM: <p class="mt-1 text-sm text-text-muted">250711356965</p>
    let pid = null;
    const pTags = document.querySelectorAll('p.text-text-muted, p.text-text-secondary, p.text-text-primary');
    for (let p of pTags) {
        let text = p.textContent.trim();
        if (/^\d{11,15}$/.test(text)) {
            pid = text;
            break;
        }
    }

    // Extract ICD code from summary: ICD Code: 8D61.1;
    let icdCode = null;
    for (let p of pTags) {
        let text = p.textContent;
        let icdMatch = text.match(/ICD Code:\s*([A-Z0-9., ]+)/i);
        if (icdMatch && icdMatch[1]) {
            icdCode = icdMatch[1].replace(/[^A-Z0-9., ]/ig, '').trim();
            break;
        }
    }

    if (!pid) {
        showMiasToast('❌ PID not found in active card', false);
        return;
    }

    console.log(`✅ [MIAS] Found PID: ${pid} | ICD: ${icdCode || 'None'}`);

    if (icdCode) {
        localStorage.setItem('mias_case_icd', icdCode);
        localStorage.setItem('mias_case_pid', pid);
        showMiasToast(`🔍 Searching PID: ${pid} (ICD: ${icdCode})`, true);
    } else {
        showMiasToast(`🔍 Searching PID: ${pid} (No ICD found)`, true);
    }

    // Create an invisible iframe to perform the search without navigating away
    const existingFrame = document.getElementById('mias-bg-frame');
    if (existingFrame) existingFrame.remove();

    const iframe = document.createElement('iframe');
    iframe.id = 'mias-bg-frame';
    iframe.style.display = 'none';
    iframe.style.width = '1200px';
    iframe.style.height = '800px';
    iframe.src = window.location.origin + window.location.pathname; // load base page without query params
    document.body.appendChild(iframe);

    iframe.onload = () => {
        console.log("👁️‍🗨️ [MIAS] Background iframe loaded. Waiting for search input...");
        const iframeDoc = iframe.contentWindow.document;

        let inputAttempts = 0;
        const inputInterval = setInterval(() => {
            inputAttempts++;
            if (inputAttempts > 30) {
                clearInterval(inputInterval);
                showMiasToast('❌ Search input not found in background', false);
                iframe.remove();
                return;
            }

            // 1. Find and enter PID
            const searchInput = iframeDoc.querySelector('input[placeholder="Search patients..."]');
            if (searchInput) {
                clearInterval(inputInterval);

                searchInput.value = pid;
                searchInput.dispatchEvent(new Event('input', { bubbles: true }));
                searchInput.dispatchEvent(new Event('change', { bubbles: true }));
                searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));

                // 2. Wait for suggestion and click
                let attempts = 0;
                const suggestionInterval = setInterval(() => {
                    attempts++;
                    if (attempts > 30) {
                        clearInterval(suggestionInterval);
                        showMiasToast('❌ Timed out waiting for suggestion in background', false);
                        iframe.remove();
                        return;
                    }

                    const listItems = iframeDoc.querySelectorAll('.motion-list-item');
                    for (let item of listItems) {
                        if (item.textContent.includes(pid)) {
                            console.log("🖱️ [MIAS] Found suggestion in background, clicking...");
                            clearInterval(suggestionInterval);
                            item.click();

                            // 3. Wait for DIAGNOSIS section to load
                            let diagAttempts = 0;
                            const diagInterval = setInterval(() => {
                                diagAttempts++;
                                if (diagAttempts > 40) {
                                    clearInterval(diagInterval);
                                    showMiasToast('❌ Timed out waiting for DIAGNOSIS in background', false);
                                    iframe.remove();
                                    return;
                                }

                                const allSpans = iframeDoc.querySelectorAll('span');
                                let diagnosisSpan = null;
                                for (let span of allSpans) {
                                    if (span.textContent.trim() === 'DIAGNOSIS') {
                                        diagnosisSpan = span;
                                        break;
                                    }
                                }

                                if (diagnosisSpan) {
                                    clearInterval(diagInterval);
                                    const container = diagnosisSpan.closest('div[role="button"]') || diagnosisSpan.closest('div');
                                    if (!container) {
                                        iframe.remove();
                                        return;
                                    }

                                    const icdBadges = container.querySelectorAll('span.inline-flex');
                                    if (icdBadges.length === 0) return; // wait for them to render

                                    const expectedCodes = icdCode.split(',').map(s => s.trim()).filter(Boolean);
                                    let matchedCodes = [];
                                    for (let badge of icdBadges) {
                                        for (let code of expectedCodes) {
                                            if (badge.textContent.includes(code) && !matchedCodes.includes(code)) {
                                                matchedCodes.push(code);
                                            }
                                        }
                                    }

                                    let matchFound = (matchedCodes.length === expectedCodes.length) && expectedCodes.length > 0;

                                    // 4. Update the UI in the MAIN window (the active card)
                                    showMiasToast(matchFound ? `✅ ICD MATCH (${icdCode})` : `❌ ICD MISMATCH (Expected: ${icdCode})`, matchFound);

                                    // Highlight the active card summary
                                    const mainCards = document.querySelectorAll('.mb-3.rounded-xl.p-4, .case-card, .card, div[class*="rounded-xl"]');
                                    let targetCard = null;
                                    for (let card of mainCards) {
                                        if (card.textContent.includes(pid)) {
                                            targetCard = card;
                                            break;
                                        }
                                    }
                                    if (!targetCard && mainCards.length > 0) targetCard = mainCards[0];

                                    if (targetCard) {
                                        targetCard.style.border = matchFound ? '2px solid #28a745' : '2px solid #dc3545';
                                        targetCard.style.backgroundColor = matchFound ? '#e6f4ea' : '#fce8e6';

                                        // Inject a badge
                                        let badge = targetCard.querySelector('.mias-card-badge');
                                        if (!badge) {
                                            badge = document.createElement('div');
                                            badge.className = 'mias-card-badge';
                                            badge.style.fontWeight = 'bold';
                                            badge.style.marginTop = '10px';
                                            targetCard.appendChild(badge);
                                        }
                                        badge.style.color = matchFound ? '#28a745' : '#dc3545';
                                        badge.textContent = matchFound ? `✅ VERIFIED: ICD ${icdCode} Matches Patient Record` : `❌ MISMATCH: Patient Record lacks some codes from ${icdCode}`;
                                        badge.style.cursor = 'pointer';
                                        badge.title = 'Click to copy ICD code';
                                        badge.onmouseover = () => { badge.style.textDecoration = 'underline'; };
                                        badge.onmouseout = () => { badge.style.textDecoration = 'none'; };
                                        badge.onclick = (e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            const copyText = matchFound ? `Verified ICD code: ${icdCode}` : `Mismatched ICD code: ${icdCode}`;
                                            navigator.clipboard.writeText(copyText).then(() => {
                                                showMiasToast(`📋 Copied: ${copyText}`, true);
                                            }).catch(err => console.error('Failed to copy text: ', err));
                                        };
                                    }

                                    iframe.remove();
                                }
                            }, 500);
                            return;
                        }
                    }
                }, 500);
            }
        }, 100);
    };
}

function autofillIcdCodeTextarea() {
    let icdCode = localStorage.getItem('mias_case_icd');
    if (!icdCode) return;

    const pTags = document.querySelectorAll('p');
    for (let p of pTags) {
        if (p.textContent.trim().startsWith('ICD Code')) {
            const container = p.parentElement;
            if (container) {
                const textarea = container.querySelector('textarea');
                if (textarea && !textarea.value && !textarea.dataset.miasFilled) {
                    textarea.value = icdCode;
                    textarea.dataset.miasFilled = 'true';
                    textarea.dispatchEvent(new Event('input', { bubbles: true }));
                    textarea.dispatchEvent(new Event('change', { bubbles: true }));
                    textarea.style.backgroundColor = '#e6f4ea';
                    console.log(`✅ [MIAS] Autofilled ICD Code Textarea with: ${icdCode}`);
                }
            }
        }
    }
}

function injectOpenPatientButton() {
    if (window.location.href.includes('type=case-records')) {
        const pTags = document.querySelectorAll('p, span, div');
        for (let p of pTags) {
            if (p.dataset.miasBtnInjected) continue;

            let text = "";
            for (let child of p.childNodes) {
                if (child.nodeType === Node.TEXT_NODE) text += child.textContent;
            }
            text = text.trim();

            if (/^\d{11,15}$/.test(text)) {
                p.dataset.miasBtnInjected = "true";

                const btnContainer = document.createElement('div');
                btnContainer.className = 'mias-open-btn';
                btnContainer.style.marginTop = '4px';
                btnContainer.style.marginBottom = '8px';

                const btn = document.createElement('button');
                btn.textContent = '↗️ Open Patient Report (' + text + ')';
                btn.style.cssText = 'padding: 4px 10px; background: #007bff; color: white; border-radius: 6px; font-size: 12px; cursor: pointer; border: none; font-weight: bold; box-shadow: 0 2px 4px rgba(0,0,0,0.1); transition: background 0.2s;';
                btn.onmouseover = () => btn.style.background = '#0056b3';
                btn.onmouseout = () => btn.style.background = '#007bff';
                btn.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    localStorage.setItem('mias_auto_open_pid', text);
                    window.open(window.location.origin + window.location.pathname, '_blank');
                };

                btnContainer.appendChild(btn);
                p.insertAdjacentElement('afterend', btnContainer);
            }
        }
    }
}

function handleAutoOpenPatient() {
    const autoOpenPid = localStorage.getItem('mias_auto_open_pid');
    if (autoOpenPid && !window.location.href.includes('type=case-records')) {
        console.log("👁️‍🗨️ [MIAS] Auto-opening patient from cross-tab command...");
        localStorage.removeItem('mias_auto_open_pid');

        let inputAttempts = 0;
        const inputInterval = setInterval(() => {
            inputAttempts++;
            if (inputAttempts > 30) {
                clearInterval(inputInterval);
                showMiasToast('❌ Search input not found for auto-open', false);
                return;
            }

            const searchInput = document.querySelector('input[placeholder="Search patients..."]');
            if (searchInput) {
                clearInterval(inputInterval);

                searchInput.value = autoOpenPid;
                searchInput.dispatchEvent(new Event('input', { bubbles: true }));
                searchInput.dispatchEvent(new Event('change', { bubbles: true }));
                searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));

                // Wait for suggestion and click
                let attempts = 0;
                const suggestionInterval = setInterval(() => {
                    attempts++;
                    if (attempts > 30) {
                        clearInterval(suggestionInterval);
                        showMiasToast('❌ Timed out waiting for suggestion', false);
                        return;
                    }

                    const listItems = document.querySelectorAll('.motion-list-item');
                    for (let item of listItems) {
                        if (item.textContent.includes(autoOpenPid)) {
                            console.log("🖱️ [MIAS] Found suggestion for auto-open, clicking...");
                            clearInterval(suggestionInterval);
                            item.click();
                            return;
                        }
                    }
                }, 500);
            }
        }, 100);
    }
}


// ==================================================================================
// SCRIPT EXECUTION START
// ==================================================================================

// ==================================================================================
// SCRIPT EXECUTION START
// ==================================================================================

function checkAutoCaseRecordMatch() {
    if (!window.location.href.includes('type=case-records')) return;

    // Find PID from the active card
    let pid = null;
    const pTags = document.querySelectorAll('p.text-text-muted, p.text-text-secondary, p.text-text-primary');
    for (let p of pTags) {
        let text = p.textContent.trim();
        if (/^\d{11,15}$/.test(text)) {
            pid = text;
            break;
        }
    }

    if (pid) {
        const lastPid = sessionStorage.getItem('mias_last_case_pid');
        if (pid !== lastPid) {
            sessionStorage.setItem('mias_last_case_pid', pid);
            console.log(`[MIAS] New PID detected automatically (${pid}). Fetching and matching...`);
            handleCaseRecordMatch();
        }
    }
}


// We need a permanent observer because the web framework might wipe the DOM
// PERFORMANCE: Throttled to run at most once every 1000ms, and only watches
// direct children of body (not full subtree) to avoid firing on every micro-change.
const _throttledPersistentCheck = _miasThrottle(() => {
    if (_MIAS_IS_FETCHER) return;
    // Re-inject buttons if they go missing
    if (document.querySelector('button[aria-pressed]') || document.querySelector('main')) {
        initManualMode(); // This runs only once thanks to window.miasInitialized

        // But we continuously make sure our UI is present
        if (!document.getElementById('mias-location-badge')) {
            if (window.miasElements) {
                if (window.miasElements.badge) document.body.appendChild(window.miasElements.badge);
            }
        }
    }

    // Skip patient-profile-only checks while on the approvals page or Lab Results modal
    if (location.pathname.startsWith('/approvals') || window.__miasPvActive) return;

    // Continuously check for ICD Match on patient profile pages
    injectOpenPatientButton();

    // Autofill ICD Code textarea if present
    autofillIcdCodeTextarea();

    // Auto-fetch if new PID is detected
    checkAutoCaseRecordMatch();
}, 400);

const persistentObserver = new MutationObserver(_throttledPersistentCheck);
// PERF: Only watch direct body children, not full subtree — and skip in fetcher iframe
if (!_MIAS_IS_FETCHER) persistentObserver.observe(document.body, { childList: true });

handleAutoOpenPatient();

console.log("✅ [MIAS] vHealth Assistant Mode script loaded. Auto-approve REMOVED. Press 'a' or click the Analyze button.");

// ==================================================================================
// UNKNOWN TEST TRACKING
// ==================================================================================
function miasExtAlive() {
    try { return !!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
}
let _miasStaleWarned = false;
function miasWarnStale() {
    if (_miasStaleWarned) return;
    _miasStaleWarned = true;
    try { showMiasToast('🔄 vHealth Assistant was updated. Refresh this page to use the new version.', false); } catch (e) { }
}

function saveUnknownTest(testName) {
    if (!testName || testName === "Unknown Parameter") return;
    if (!miasExtAlive()) { miasWarnStale(); return; }
    try {
        chrome.storage.local.get(['mias_unknown_tests'], (res) => {
            let tests = res.mias_unknown_tests || [];
            if (!tests.includes(testName)) {
                tests.push(testName);
                try { chrome.storage.local.set({ mias_unknown_tests: tests }); } catch (e) { miasWarnStale(); }
                console.log(`[MIAS] Saved unknown test: ${testName}`);
            }
        });
    } catch (e) { miasWarnStale(); }
}


// ==================================================================================
// OFFSET TABS: the popup opens ".../approvals?type=lab-results#mias_offset=N&mias_limit=25&mias_continue=1"
// This tab starts auto-run at row N (0-based) of the pending list and handles `limit` rows.
// ==================================================================================
(function offsetTabStart() {
    ['mias_tab_pct', 'mias_tab_n', 'mias_tab_continue', 'mias_tab_limit'].forEach(k => sessionStorage.removeItem(k));
    return; // disabled in no-auto-approve build
    const m = location.hash.match(/mias_pct=(\d+)&mias_n=(\d+)&mias_continue=(\d)/);
    if (m) {
        sessionStorage.setItem('mias_tab_pct', m[1]);
        sessionStorage.setItem('mias_tab_n', m[2]);
        sessionStorage.setItem('mias_tab_continue', m[3] === '1' ? 'true' : 'false');
    }
    const pctStr = sessionStorage.getItem('mias_tab_pct');
    if (pctStr === null) return;
    const pct = parseInt(pctStr, 10);
    const n = Math.max(1, parseInt(sessionStorage.getItem('mias_tab_n') || '1', 10));
    let tries = 0;
    const timer = setInterval(() => {
        if (++tries > 120) { clearInterval(timer); return; }
        const rows = document.querySelectorAll('button[aria-pressed]');
        if (!rows.length || typeof window.miasMoveToNextPatient !== 'function') return;
        clearInterval(timer);
        // Start at pct% of the CURRENT pending list; handle one slice (list/n rows), then reload and recompute.
        const offset = Math.floor(rows.length * pct / 100);
        const limit = Math.max(1, Math.ceil(rows.length / n));
        sessionStorage.setItem('mias_tab_limit', String(limit));
        if (offset >= rows.length) {
            sessionStorage.setItem('mias_auto_running', 'false');
            showMiasToast('Nothing left at ' + pct + '%. Done.', true);
            return;
        }
        sessionStorage.setItem('mias_auto_running', 'false'); // assistant build
        sessionStorage.setItem('mias_batch_count', '0');
        sessionStorage.setItem('mias_total_processed', '0');
        if (m && window._miasClearSkipped) window._miasClearSkipped(); // only on the first launch, not on slice reloads
        window.miasAutomatedActionTriggered = false;
        rows[offset].click();
    }, 500);
})();





// ==================================================================================
// PATIENT VIEW — replaces the site's list + report card on the lab-result approvals
// page with one card per patient. Patients are fetched one at a time in the background:
// the site's own search box is set to the patient ID (so all of that patient's tests are
// listed together), each report is opened in the hidden site card and graded by MIAS,
// and the patient's card (case details + every report) appears only when complete.
// Finished cards are never redrawn while you use them, so you can review and approve a
// patient while the others are still being fetched.
// Each finding's Status can be changed; Approve all writes exactly the statuses shown and
// approves through the site's own "Approve & Next" button after a confirmation.
// Waits go through the extension's background worker so fetching continues while the tab
// is in the background.
// ==================================================================================
(function patientView() {
    if (window.__miasPatientView) return;
    window.__miasPatientView = true;

    // ---------- background-safe sleep ----------
    let tickPort = null, tickId = 0;
    const tickWait = new Map();
    function port() {
        if (tickPort) return tickPort;
        if (!miasExtAlive()) return null;
        try {
            tickPort = chrome.runtime.connect({ name: 'mias-tick' });
            tickPort.onMessage.addListener((m) => { const f = tickWait.get(m.id); if (f) { tickWait.delete(m.id); f(); } });
            tickPort.onDisconnect.addListener(() => { tickPort = null; tickWait.forEach(f => f()); tickWait.clear(); });
        } catch (e) { tickPort = null; }
        return tickPort;
    }
    function sleep(ms) {
        if (!document.hidden) return new Promise(r => setTimeout(r, ms));
        const p = port();
        if (!p) return new Promise(r => setTimeout(r, ms));
        return new Promise(r => { const id = ++tickId; tickWait.set(id, r); try { p.postMessage({ id, ms }); } catch (e) { tickWait.delete(id); setTimeout(r, ms); } });
    }

    const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const cssq = (t) => (window.CSS && CSS.escape) ? CSS.escape(t) : String(t).replace(/["\\]/g, '\\$&');
    const isApprovalsUrl = () => location.pathname.startsWith('/approvals') && /type=lab-results/.test(location.search);
    const OK_GRADES = ['Normal', 'High', 'Low'];
    const IS_FETCHER = _MIAS_IS_FETCHER;
    const inPanel = (el) => !IS_FETCHER && !!(el && el.closest && el.closest('#mias-pv'));
    function findApprovalsScope() {
        const hs = document.querySelectorAll('h1,h2');
        for (let i = 0; i < hs.length; i++) {
            const h = hs[i];
            if (inPanel(h)) continue;
            if (!/^\s*Lab Result Approvals\s*$/i.test(h.textContent || '')) continue;
            return h.closest('.motion-dialog, [role="dialog"], .aqua-pop') || h.closest('main') || document.body;
        }
        return null;
    }
    function onPendingTab(scope) {
        const root = scope || document;
        const tabs = Array.from(root.querySelectorAll('[role="tab"]')).filter(t => !inPanel(t));
        if (!tabs.length) return true;
        const pending = tabs.find(t => /pending\s+approvals/i.test(t.textContent || ''));
        if (!pending) return true;
        return pending.getAttribute('aria-selected') === 'true' || pending.classList.contains('is-active');
    }
    const pvScope = () => (!IS_FETCHER && findApprovalsScope()) || document;
    const onPage = () => IS_FETCHER ? isApprovalsUrl() : !!(isApprovalsUrl() || findApprovalsScope());

    // ---------- reading the site ----------
    // Use leaf textContent + WeakMap cache to avoid forced synchronous layout (innerText)
    // across hundreds of list rows on every poll tick.
    const _rowCache = new WeakMap();
    function rowLines(b) {
        const out = [];
        const nodes = b.querySelectorAll('*');
        for (let i = 0; i < nodes.length; i++) {
            const el = nodes[i];
            if (el.children.length) continue;
            const x = (el.textContent || '').replace(/\s+/g, ' ').trim();
            if (x) out.push(x);
        }
        if (out.length) return out;
        const t = (b.textContent || '').replace(/\s+/g, ' ').trim();
        return t ? [t] : [];
    }
    function rowInfo(b) {
        const raw = b.textContent || '';
        const cached = _rowCache.get(b);
        if (cached && cached.raw === raw) return cached.info;
        const lines = rowLines(b);
        const idLine = lines.find(l => /\d{10,}/.test(l)) || '';
        const pid = (idLine.match(/\d{10,}/) || [''])[0];
        const name = idLine.replace(/\d{10,}/, '').replace(/[·.\-\s]+$/, '').trim();
        const flag = (lines.find(l => /^(NORMAL|ABNORMAL|CRITICAL)$/i.test(l)) || '').toUpperCase();
        const info = { btn: b, title: lines[0] || '', pid, name, flag, key: lines.length && idLine ? lines[0] + ' | ' + idLine : '' };
        _rowCache.set(b, { raw, info });
        return info;
    }
    // vHealth sometimes keeps an approved report in its pending list until the page is
    // reloaded. Reports approved here are remembered for 20 minutes (shared by every tab and
    // the background fetcher) and left out, so they are never shown or fetched again.
    const APPROVED_KEY = 'mias_pv_approved', APPROVED_TTL = 20 * 60 * 1000;
    let approvedCache = null, approvedAt = 0;
    function approvedStore() {
        if (approvedCache && Date.now() - approvedAt < 1000) return approvedCache;
        let o = {};
        try { o = JSON.parse(localStorage.getItem(APPROVED_KEY) || '{}') || {}; } catch (e) { o = {}; }
        const cut = Date.now() - APPROVED_TTL;
        Object.keys(o).forEach(k => { if (o[k] < cut) delete o[k]; });
        approvedCache = o; approvedAt = Date.now();
        return o;
    }
    const isApprovedKey = (k) => !!approvedStore()[k];
    function markApproved(keys) {
        const o = Object.assign({}, approvedStore());
        keys.forEach(k => { o[k] = Date.now(); });
        try { localStorage.setItem(APPROVED_KEY, JSON.stringify(o)); } catch (e) { }
        approvedCache = o; approvedAt = Date.now();
    }
    function siteRowButtons() {
        const all = pvScope().querySelectorAll('button[aria-pressed]');
        if (IS_FETCHER) return Array.from(all);
        const root = document.getElementById('mias-pv');
        return root ? Array.from(all).filter(b => !root.contains(b)) : Array.from(all);
    }
    function rawRowsSnapshot() {
        const btns = siteRowButtons();
        const n = btns.length;
        if (!n) return { count: 0, sig: '0' };
        const first = rowInfo(btns[0]).key || (btns[0].textContent || '').trim().slice(0, 40);
        const last = rowInfo(btns[n - 1]).key || (btns[n - 1].textContent || '').trim().slice(0, 40);
        return { count: n, sig: n + '|' + first + '|' + last };
    }
    function allRows() {
        const store = approvedStore();
        return siteRowButtons().map(rowInfo).filter(r => r.pid && !store[r.key]);
    }
    const findRow = (key) => allRows().find(r => r.key === key);

    function searchBox() {
        return Array.from(pvScope().querySelectorAll('input')).find(i => !inPanel(i) &&
            /search approvals|search patient name/i.test((i.getAttribute('aria-label') || '') + ' ' + (i.getAttribute('placeholder') || '')));
    }
    function setSearch(text) {
        const box = searchBox();
        if (!box) return false;
        if (box.value === text) return true;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, text);
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    }
    async function searchFor(pid, maxMs) {
        if (!setSearch(pid)) return false;
        const until = Date.now() + (maxMs || 4000);
        let lastFull = 0;
        while (Date.now() < until) {
            const rawN = siteRowButtons().length;
            await sleep(rawN > 60 ? 120 : 40);
            const now = Date.now();
            if (rawN > 60 && now - lastFull < 450) continue;
            lastFull = now;
            const rs = allRows();
            if (rs.length && rs.every(r => r.pid === pid)) return true;
        }
        return allRows().some(r => r.pid === pid);
    }
    async function clearSearch(maxMs) {
        const box = searchBox();
        if (!box || !box.value) return;
        const before = rawRowsSnapshot();
        setSearch('');
        const start = Date.now();
        const until = start + (maxMs || 4000);
        let stableAt = 0, lastSig = '';
        while (Date.now() < until) {
            await sleep(80);
            const cur = rawRowsSnapshot();
            if (cur.count > before.count + 1) {
                await sleep(120);
                return;
            }
            if (cur.count > 0 && cur.sig !== before.sig) {
                if (cur.sig !== lastSig) { lastSig = cur.sig; stableAt = Date.now(); }
                else if (Date.now() - stableAt >= 200) return;
            }
            if (cur.count > 0 && cur.sig === before.sig && (Date.now() - start > 1000 || (knownTotal && cur.count >= knownTotal))) {
                return;
            }
        }
    }

    let _cachedApproveBtn = null;
    function approveButton() {
        const scope = pvScope();
        if (_cachedApproveBtn && _cachedApproveBtn.isConnected && !_cachedApproveBtn.disabled && !inPanel(_cachedApproveBtn) && scope.contains(_cachedApproveBtn)) return _cachedApproveBtn;
        const styled = scope.querySelector('button[data-mias-styled]:not([disabled])');
        if (styled && !inPanel(styled)) return (_cachedApproveBtn = styled);
        const btns = Array.from(scope.querySelectorAll('button:not([aria-pressed])')).filter(b => !b.disabled && !inPanel(b));
        return (_cachedApproveBtn = btns.find(b => /approve\s*&\s*next|mias approve/i.test(b.textContent || '')) || null);
    }

    // The per-finding Status control used to be a <select>. The site now renders it as a
    // custom button ("aqua-control") that opens a popover of options, keeping the same
    // aria-label ("<finding> status"). Both shapes are handled here.
    const STATUS_CTL_SEL = 'select[aria-label$=" status"], button[aria-label$=" status"], [role="combobox"][aria-label$=" status"], [aria-haspopup][aria-label$=" status"]';
    const normTxt = (t) => String(t || '').replace(/\s+/g, ' ').trim();

    function statusCtls() {
        const seen = new Set();
        return Array.from(pvScope().querySelectorAll(STATUS_CTL_SEL)).filter(el => {
            if (inPanel(el) || seen.has(el)) return false;
            seen.add(el);
            return true;
        });
    }
    const statusCtl = (name) => statusCtls().find(el => el.getAttribute('aria-label') === name + ' status');

    // Current status: the <select> value, or the label the custom trigger shows.
    function statusValue(el) {
        if (!el) return '';
        if (el.tagName === 'SELECT') return el.value;
        const span = Array.from(el.querySelectorAll('span')).find(s => STATUS_WORDS
            .some(w => w.toLowerCase() === normTxt(s.textContent).toLowerCase()));
        return normTxt(span ? span.textContent : el.textContent);
    }

    function readFindings() {
        const scope = pvScope();
        return statusCtls().map(el => {
            const name = el.getAttribute('aria-label').replace(/ status$/, '');
            const v = scope.querySelector('input[aria-label="' + cssq(name + ' value') + '"]');
            const r = scope.querySelector('input[aria-label="' + cssq(name + ' reference') + '"]');
            const options = el.tagName === 'SELECT'
                ? Array.from(el.options).map(o => o.value).filter(Boolean)
                : STATUS_WORDS.slice();
            return { name, value: v ? v.value : '', ref: r ? r.value : '', status: statusValue(el), options };
        });
    }

    async function setStatus(name, status) {
        const el = statusCtl(name);
        if (!el) return false;
        const want = String(status).trim().toLowerCase();
        if (statusValue(el).toLowerCase() === want) return true;

        if (el.tagName === 'SELECT') {
            Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, status);
            ['input', 'change', 'blur'].forEach(t => el.dispatchEvent(new Event(t, { bubbles: true })));
            return el.value === status;
        }

        const reportKey = getReportKey().key;
        const ok = await _miasQueueStatus(() => _miasPickStatus(() => statusCtl(name), status, () => getReportKey().key === reportKey, sleep));
        if (!ok) console.warn('[MIAS] Could not set status "' + status + '" for ' + name);
        return ok;
    }

    // Header chips of the open report: age/sex, diagnosis, ordering doctor, department.
    function findReportPane() {
        let pane = approveButton();
        while (pane && pane !== document.body && !/\d{10,}/.test(pane.textContent || '')) pane = pane.parentElement;
        return pane && pane !== document.body ? pane : null;
    }
    function readHeader() {
        const pane = findReportPane();
        const lines = ((pane && pane.innerText) || '').split('\n').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 14);
        const age = (lines.find(l => /^\d+\s*(?:yrs?|years?|days?|months?|mos?)\s*·/i.test(l)) || '');
        const dx = (lines.find(l => /^Dx:/.test(l)) || '').replace(/^Dx:\s*/, '');
        const byIdx = lines.findIndex(l => /^By\s+\S/.test(l));
        const by = byIdx >= 0 ? lines[byIdx].replace(/^By\s+/, '') : '';
        const dept = byIdx >= 0 && lines[byIdx + 1] && !/^\d+\s*\/\s*\d+$/.test(lines[byIdx + 1]) ? lines[byIdx + 1] : '';
        return { age, dx, by, dept };
    }

    // "Summary & Clinical Details": primary diagnosis, clinical indication, result summary.
    async function readCase() {
        const btn = Array.from(pvScope().querySelectorAll('button:not([aria-pressed])')).find(b => !inPanel(b) && /Summary\s*&\s*Clinical Details/i.test(b.textContent || ''));
        if (!btn) return {};
        if (btn.getAttribute('aria-expanded') !== 'true') btn.click();
        const LABELS = { 'PRIMARY DIAGNOSIS': 'diagnosis', 'CLINICAL INDICATION': 'indication', 'RESULT SUMMARY': 'summary' };
        let lines = [];
        for (let i = 0; i < 15; i++) {
            lines = (btn.parentElement.innerText || '').split('\n').map(s => s.trim()).filter(Boolean);
            if (lines.some(l => LABELS[l.toUpperCase()])) break;
            await sleep(20);
        }
        const out = {};
        let cur = null;
        for (const l of lines) {
            const k = LABELS[l.toUpperCase()];
            if (k) { cur = k; out[k] = ''; continue; }
            if (!cur || /^(hide|view)$/i.test(l)) continue;
            out[cur] = (out[cur] ? out[cur] + ' ' : '') + l;
        }
        return out;
    }

    // MIAS's per-finding result, e.g. {"Calcium": "8.9 (Normal)"} -> finding.mias = "Normal".
    const STATUS_WORDS = ['Normal', 'Low', 'High', 'Critically Low', 'Critically High'];
    function attachMias(findings, values) {
        const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        const entries = Object.entries(values).map(([k, v]) => {
            const m = String(v).match(/^\s*(.*?)\s*\(([^)]+)\)\s*$/);
            const st = m && STATUS_WORDS.find(w => w.toLowerCase() === m[2].trim().toLowerCase());
            return { k: norm(k), val: m ? m[1].trim() : '', st };
        }).filter(e => e.st);
        const used = new Set();
        for (const f of findings) {
            const n = norm(f.name);
            let e = entries.find(x => !used.has(x) && x.k === n) ||
                entries.find(x => !used.has(x) && n && (x.k.includes(n) || n.includes(x.k))) ||
                entries.find(x => !used.has(x) && x.val && x.val === String(f.value).trim());
            if (!e && entries.length === 1 && findings.length === 1) e = entries[0];
            if (e) { used.add(e); f.mias = e.st; }
        }
    }

    // Opens a report in the hidden site card and waits until the card really shows it: the
    // list selection, the card's own title and the patient ID must all match, so findings of
    // the previous report are never read. Up to ~12 s, with one retry click for slow loads.
    function cardShows(r) {
        const k = (typeof getReportKey === 'function') ? getReportKey().key : '';
        if (k !== r.key) return false;
        // The report card (around the Approve button) starts with the test name, then "Name · ID".
        const norm = (x) => String(x || '').toLowerCase().replace(/\s+/g, ' ').trim();
        const pane = findReportPane();
        if (!pane) return false;
        const heading = pane.querySelector('h1, h2, h3');
        const headTxt = heading ? norm(heading.textContent) : '';
        const paneTxt = pane.textContent || '';
        if (headTxt === norm(r.title) && paneTxt.includes(r.pid)) return true;
        const lines = (pane.innerText || '').split('\n').map(norm).filter(Boolean).slice(0, 4);
        return lines.includes(norm(r.title)) && lines.some(l => l.includes(r.pid));
    }
    async function openReport(key, maxMs) {
        const r = findRow(key);
        if (!r) return false;
        const deadline = maxMs ? Date.now() + maxMs : Infinity;
        for (let attempt = 0; attempt < 2; attempt++) {
            const row = findRow(key);
            if (!row) return false;
            const clicked = row.btn.getAttribute('aria-pressed') !== 'true' || attempt > 0;
            if (clicked) row.btn.click();
            for (let i = 0; i < 120; i++) {
                if (i > 0 || clicked) await sleep(35);
                if (Date.now() > deadline) return false;
                if (!cardShows(row)) continue;
                // Most reports have a Status dropdown per finding; text-only reports may not.
                if (statusCtls().length) return true;
                if (i > 14 && pvScope().querySelector('input[aria-label$=" value"], textarea')) return true;
            }
        }
        return false;
    }

    async function analyse(key, withCase) {
        if (!(await openReport(key))) return { ok: false, grade: 'Not loaded', findings: [] };
        for (let i = 0; i < 40 && _miasIsAnalyzing; i++) await sleep(25);
        const t0 = Date.now();
        try { await analyzeAndSetGrade(false, { skipDelay: true, readOnly: true }); } catch (e) { /* handled below */ }
        const r = findRow(key) || {};
        const a = currentAnalysisData || {};
        const fresh = a.at && a.at >= t0 && a.patientId === r.pid && a.testProfile === r.title;
        const grade = fresh ? a.grade : 'Unrecognised';
        const ok = fresh && OK_GRADES.includes(grade) && r.flag !== 'CRITICAL';
        const findings = readFindings();
        if (fresh) attachMias(findings, a.values || {});
        const res = Object.assign({ ok, grade, findings }, readHeader());
        if (withCase) res.case = await readCase();
        return res;
    }

    // ---------- state ----------
    // patients: pid -> { pid, name, state: 'queued'|'checking'|'done', reports: [{key,title,flag}], info }
    const patients = new Map();
    const results = {};   // key -> analysis result
    const chosen = {};    // key -> { finding: status } changed by the user
    const unticked = new Set(), ticked = new Set();
    const rejecting = new Set(); // report keys queued for rejection (never approved)
    const approvingKeys = new Set(); // report keys currently queued/being approved
    const msgs = {};
    let approving = null, current = null; // pid being approved / pid being fetched
    let workerOn = false, workerIdle = true, showSite = false;
    // Large lists (1000+ reports): fetch ahead only this many patients that are ready but not
    // yet approved, and ask the site for its next page only when the loaded one is used up.
    // This keeps both the site's list and this view small, however many reports are pending.
    const READY_AHEAD = 50;
    let extraAhead = 0;    // raised by "Fetch more"
    let query = '';        // text in this view's patient search box
    const qNorm = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const matches = (p) => !query || qNorm(p.name).includes(query) || p.pid.includes(query);
    // Only patients with something ready to approve count, so cards with nothing approvable
    // (critical / unrecognised only) never block fetching.
    const readyCount = () => Array.from(patients.values()).filter(p => p.state === 'done' && p.reports.some(r => isTicked(r.key))).length;
    const doneOrder = [];  // pids in the order their cards were completed

    const wanted = (key, f) => (chosen[key] && chosen[key][f.name]) || f.mias || f.status;
    const isTicked = (key) => {
        const res = results[key];
        return !!(res && res.findings.length && !unticked.has(key) && !rejecting.has(key) && !approvingKeys.has(key));
    };

    let knownTotal = 0;
    let approvedCount = 0; // approved through this view since the page was opened
    function siteTotal() {
        const box = searchBox();
        if (box && box.value) return knownTotal;
        const scope = pvScope();
        const h = Array.from(scope.querySelectorAll('h1,h2')).find(x => !inPanel(x) && /lab result approvals/i.test(x.textContent || ''));
        const m = h && (h.parentElement.textContent || '').match(/approvals\s*([\d,]+)/i);
        if (m) {
            knownTotal = parseInt(m[1].replace(/,/g, ''), 10);
            return knownTotal;
        }
        // Fallback (e.g. dashboard Lab Results modal): count badge inside Pending Approvals tab
        const tab = Array.from(scope.querySelectorAll('[role="tab"]')).find(t => !inPanel(t) && /pending\s+approvals/i.test(t.textContent || ''));
        const tm = tab && (tab.textContent || '').match(/pending\s+approvals\s*([\d,]+)(\+?)/i);
        if (tm) {
            const n = parseInt(tm[1].replace(/,/g, ''), 10);
            if (!tm[2] || n > knownTotal) knownTotal = n;
        }
        return knownTotal;
    }

    function findPaginationButton() {
        const allBtns = Array.from(pvScope().querySelectorAll('button:not([aria-pressed])')).filter(b => !inPanel(b));
        const visible = (b) => b.getClientRects().length > 0;
        const enabled = allBtns.filter(b => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && visible(b));
        const label = (b) => ((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')).replace(/\s+/g, ' ').trim();
        let more = enabled.find(b => {
            const t = label(b);
            if (/approve|reject|skip|prev|previous|back|first/i.test(t)) return false;
            return /\b(load|show|view|see|fetch)\b.*\bmore\b|\bmore\s+results\b|\bnext\s*page\b|^\s*next\s*(?:›|»|>)?\s*$/i.test(t);
        });
        if (more) return more;
        // Numbered pagination fallback (e.g. buttons "1", "2", "3", or active button + ">")
        const cur = allBtns.find(b => visible(b) && /^\d+$/.test((b.textContent || '').trim()) &&
            (b.getAttribute('aria-current') === 'page' || (b.disabled && b.parentElement && Array.from(b.parentElement.querySelectorAll('button')).filter(x => /^\d+$/.test((x.textContent || '').trim())).length > 1)));
        if (cur && cur.parentElement) {
            const scope = cur.parentElement.parentElement || cur.parentElement;
            const nextNum = String(parseInt((cur.textContent || '').trim(), 10) + 1);
            more = enabled.find(b => scope.contains(b) && (b.textContent || '').trim() === nextNum)
                || enabled.find(b => scope.contains(b) && /^[›»>]$/.test((b.textContent || '').trim()));
        }
        return more || null;
    }

    function loadMore() {
        const first = (allRows()[0] || {}).btn || siteRowButtons()[0];
        let scrolled = false;
        let el = first && first.parentElement;
        while (el && el !== document.body) {
            const cs = getComputedStyle(el);
            if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 4) {
                if (el.scrollTop + el.clientHeight >= el.scrollHeight - 4) {
                    el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 40);
                }
                el.scrollTop = el.scrollHeight;
                el.dispatchEvent(new Event('scroll', { bubbles: true }));
                scrolled = true;
                break;
            }
            el = el.parentElement;
        }
        const more = findPaginationButton();
        if (more) {
            try { more.scrollIntoView({ block: 'nearest' }); } catch (_) { }
            more.click();
            return true;
        }
        return scrolled;
    }

    async function waitForListChange(before, maxMs) {
        const until = Date.now() + (maxMs || 3500);
        let sawEmpty = false;
        while (Date.now() < until) {
            await sleep(120);
            const cur = rawRowsSnapshot();
            if (cur.count === 0) { sawEmpty = true; continue; }
            if (cur.sig !== before.sig || sawEmpty) {
                await sleep(150);
                return rawRowsSnapshot();
            }
        }
        return rawRowsSnapshot();
    }

    async function advanceListForMore(discFn, maxSteps) {
        const b = searchBox();
        if (b && b.value) {
            await clearSearch(4000);
            const added = discFn();
            if (added > 0) return { added, moved: true };
        }
        let movedAny = false;
        const limit = maxSteps || 15;
        for (let step = 0; step < limit; step++) {
            const before = rawRowsSnapshot();
            const tot = siteTotal();
            if (tot > 0 && before.count >= tot && !findPaginationButton()) break;
            if (!loadMore()) break;
            const after = await waitForListChange(before, 3500);
            if (after.sig === before.sig) break;
            movedAny = true;
            const added = discFn();
            if (added > 0) return { added, moved: true };
        }
        return { added: 0, moved: movedAny };
    }

    async function ensurePatientLoaded(pid, maxPages) {
        if (allRows().some(r => r.pid === pid)) return true;
        await searchFor(pid, 2800);
        if (allRows().some(r => r.pid === pid)) return true;
        await clearSearch(4000);
        if (allRows().some(r => r.pid === pid)) return true;
        const limit = maxPages || 15;
        for (let step = 0; step < limit; step++) {
            const before = rawRowsSnapshot();
            if (!loadMore()) break;
            const after = await waitForListChange(before, 3000);
            if (allRows().some(r => r.pid === pid)) return true;
            if (after.sig === before.sig) break;
        }
        return false;
    }

    function discover() {
        let added = 0;
        for (const r of allRows()) {
            let p = patients.get(r.pid);
            if (!p) { patients.set(r.pid, { pid: r.pid, name: r.name, state: 'queued', reports: [], info: {} }); added++; continue; }
            if (p.state === 'done' && !p.reports.some(x => x.key === r.key)) { p.state = 'queued'; added++; }
        }
        return added;
    }

    async function processPatient(p) {
        current = p.pid;
        p.state = 'checking';
        renderBar();
        await searchFor(p.pid);
        const rows = allRows().filter(r => r.pid === p.pid);
        if (!rows.length && !p.reports.length) {
            patients.delete(p.pid); current = null; renderBar(); applyFilter();
            const none = document.querySelector('#mias-pv .pv-none');
            if (query === p.pid && none) { none.style.display = ''; none.textContent = 'No pending reports found for ' + p.pid + ' in the loaded list.'; }
            return;
        }
        const reports = rows.map(r => ({ key: r.key, title: r.title, flag: r.flag }));
        if (rows[0]) p.name = rows[0].name || p.name;
        for (let i = 0; i < rows.length; i++) {
            if (approving || showSite) { p.state = p.reports.length ? 'done' : 'queued'; current = null; renderBar(); return; }
            p.progress = (i + 1) + '/' + rows.length;
            renderBar();
            if (results[rows[i].key]) continue;
            const res = await analyse(rows[i].key, true);
            results[rows[i].key] = res;
            ['age', 'dx', 'dept'].forEach(k => { if (res[k] && !p.info[k]) p.info[k] = res[k]; });
            if (res.case) {
                p.info.caseRead = true;
                ['diagnosis', 'indication'].forEach(k => { if (res.case[k]) p.info[k] = res.case[k]; });
            }
        }
        p.reports = reports;
        p.state = 'done';
        current = null;
        if (!reports.length) { patients.delete(p.pid); removeCard(p.pid); }
        else { if (!doneOrder.includes(p.pid)) doneOrder.push(p.pid); renderCard(p); }
        renderBar();
    }

    async function worker() {
        if (workerOn) return;
        workerOn = true;
        let noMoreUntil = 0, lastTotal = 0, lastAhead = extraAhead, lastQ = query;
        try {
            while (document.getElementById('mias-pv') && miasExtAlive()) {
                if (approving || showSite) { workerIdle = true; await sleep(300); continue; }
                const curTotal = siteTotal();
                if (curTotal !== lastTotal || extraAhead !== lastAhead || query !== lastQ) {
                    lastTotal = curTotal; lastAhead = extraAhead; lastQ = query; noMoreUntil = 0;
                }
                workerIdle = false;
                const queued = Array.from(patients.values()).filter(p => p.state === 'queued');
                // A patient you searched for is fetched first, even past the ready-ahead limit.
                const wantedNow = query && queued.find(matches);
                if (wantedNow) { await processPatient(wantedNow); continue; }
                const limitHit = readyCount() >= READY_AHEAD + extraAhead;
                if (queued.length && !limitHit) { await processPatient(queued[0]); continue; }
                if (limitHit && !query) {
                    workerIdle = true;
                    const sb = searchBox();
                    if (sb && sb.value) await clearSearch(4000);
                    renderBar();
                    await sleep(1000);
                    continue;
                }
                // Loaded page used up: show the full list again and ask the site for its next page.
                if (Date.now() >= noMoreUntil) {
                    const res = await advanceListForMore(discover, 15);
                    if (!res.added && !res.moved) noMoreUntil = Date.now() + 12000;
                }
                workerIdle = true;
                renderBar();
                if (!Array.from(patients.values()).some(p => p.state === 'queued')) await sleep(2000);
            }
        } finally { workerOn = false; workerIdle = true; }
    }

    // Approves one report with exactly the statuses chosen when Approve all was pressed.
    // A report that takes longer than this to open or to be accepted counts as stuck:
    // it is skipped, the next report is approved, and stuck ones get one more try at the end.
    const STUCK_MS = 2000;
    const isStuck = (r) => /^stuck\b/.test(r || '');
    async function approveOne(key, want, values) {
        const deadline = Date.now() + STUCK_MS; // opening + loading the report share one 2 s budget
        const openedRow = findRow(key);
        if (!(await openReport(key, STUCK_MS))) return findRow(key) ? 'stuck (did not open)' : 'could not open';
        // Let any in-flight grading finish before writing statuses.
        while ((_miasIsAnalyzing || _miasStatusBusy()) && Date.now() < deadline) await sleep(20);
        // Findings that have not appeared yet mean the report is still loading: wait, then skip.
        let now = readFindings();
        while (Object.keys(want).some(n => !now.find(x => x.name === n)) && Date.now() < deadline) {
            await sleep(25);
            now = readFindings();
        }
        for (const name of Object.keys(want)) {
            const f = now.find(x => x.name === name);
            if (!f) return 'stuck (report did not load)';
            if (values && values[name] != null && String(f.value).trim() !== String(values[name]).trim()) return 'value of ' + name + ' changed, stopped';
        }
        const needsChange = (fs) => fs.filter(f => want[f.name] && normTxt(f.status).toLowerCase() !== normTxt(want[f.name]).toLowerCase());
        if (needsChange(now).length) {
            for (let pass = 0; pass < 3; pass++) {
                for (const [name, st] of Object.entries(want)) await setStatus(name, st);
                await sleep(pass ? 80 : 25);
                const bad = needsChange(readFindings());
                if (!bad.length) break;
                if (pass === 2) return 'could not set status for ' + bad.map(f => f.name).join(', ') + ', stopped';
            }
        }
        if (typeof getReportKey === 'function' && getReportKey().key !== key) return 'report changed, stopped';
        // Last check right before the click: nothing may still be changing statuses, and every
        // finding must show exactly the status chosen for it.
        const last = readFindings();
        if (_miasIsAnalyzing || _miasStatusBusy() || needsChange(last).length || Object.keys(want).some(n => !last.find(x => x.name === n))) return 'stuck (statuses still changing)';
        const btn = approveButton();
        if (!btn) return 'Approve button not found';
        const rowBtn = openedRow && openedRow.btn;
        btn.click();
        // Accepted once the row is gone or the site has moved to another report.
        const until = Date.now() + STUCK_MS;
        while (Date.now() < until) {
            await sleep(40);
            if (rowBtn && (!rowBtn.isConnected || rowInfo(rowBtn).key !== key)) {
                if (!findRow(key)) return 'approved';
            } else if (!rowBtn && !findRow(key)) {
                return 'approved';
            }
            const k = (typeof getReportKey === 'function') ? getReportKey().key : '';
            if (k && k !== key) return 'sent';
        }
        return 'stuck (no confirmation from the site)';
    }

    // Rejects one report through the site's own "Reject & Next" button, with the note for
    // the technician written into the site's notes box first.
    function siteNotesBox() {
        return Array.from(pvScope().querySelectorAll('textarea')).find(t => !inPanel(t) &&
            /notes?\s+for\s+technician|revision/i.test((t.getAttribute('placeholder') || '') + ' ' + (t.getAttribute('aria-label') || '')));
    }
    function rejectButton() {
        return Array.from(pvScope().querySelectorAll('button:not([aria-pressed])')).find(b => !inPanel(b) && /reject\s*&\s*next/i.test(b.textContent || ''));
    }
    async function rejectOne(key, note) {
        const deadline = Date.now() + STUCK_MS;
        if (!(await openReport(key, STUCK_MS))) return findRow(key) ? 'stuck (did not open)' : 'could not open';
        await sleep(30);
        while (_miasIsAnalyzing && Date.now() < deadline) await sleep(50);
        if (typeof getReportKey === 'function' && getReportKey().key !== key) return 'report changed, stopped';
        const ta = siteNotesBox();
        if (!ta) return 'notes box not found';
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, note);
        ['input', 'change', 'blur'].forEach(t => ta.dispatchEvent(new Event(t, { bubbles: true })));
        let btn = null;
        for (let i = 0; i < 15; i++) { btn = rejectButton(); if (btn && !btn.disabled) break; await sleep(60); }
        if (!btn) return 'Reject button not found';
        if (btn.disabled) return 'Reject button stayed disabled';
        btn.click();
        let confirmed = false;
        const until = Date.now() + STUCK_MS;
        while (Date.now() < until) {
            await sleep(60);
            if (!findRow(key)) return 'rejected';
            const k = (typeof getReportKey === 'function') ? getReportKey().key : '';
            if (k && k !== key) return 'rejected';
            // If the site asks to confirm the rejection, confirm it once (you already confirmed in MIAS).
            if (!confirmed) {
                const appScope = findApprovalsScope();
                const dlg = Array.from(document.querySelectorAll('[role=dialog],[role=alertdialog]')).find(d => !inPanel(d) && d !== appScope && d.id !== 'mias-pv-dlg' && !d.closest('#mias-pv-dlg') && !d.contains(rejectButton()));
                const ok = dlg && Array.from(dlg.querySelectorAll('button')).find(b => !b.disabled && /^\s*(yes|confirm|reject)\b/i.test(b.textContent || '') && !/cancel/i.test(b.textContent || ''));
                if (ok) { confirmed = true; ok.click(); }
            }
        }
        return 'stuck (no confirmation from the site)';
    }

    function rejectReport(pid, key) {
        const p = patients.get(pid);
        if (!p || p.state === 'approving' || rejecting.has(key)) return;
        const rep = p.reports.find(r => r.key === key);
        if (!rep) return;
        pvConfirm({
            title: 'Reject ' + (rep.title || key.split(' | ')[0]) + ' for ' + (p.name || pid) + '?',
            warn: 'This sends the report back to the technician. Write what needs to be fixed.',
            bodyHtml: '<textarea class="dlg-note" rows="3" placeholder="Note for technician (required)"></textarea>',
            okText: '✖ Reject',
            hint: 'Press <b>Ctrl+Enter</b> or click <b>Reject</b> · <b>Esc</b> to cancel',
            danger: true,
            focus: '.dlg-note',
            validate: (ov) => {
                const t = ov.querySelector('.dlg-note');
                const v = (t.value || '').trim();
                if (!v) { t.classList.add('bad'); t.focus(); return null; }
                return v;
            },
            onOk: (note) => {
                rejecting.add(key);
                approveQueue.push({ pid, keys: [key], reject: note });
                renderCard(p, true);
                renderBar();
                runApprovals();
            }
        });
    }

    // Approve all: after the confirmation the next patient is shown at once and this
    // patient's reports are approved in the background, one patient after another.
    const approveQueue = [];   // { pid, keys, want: { key: { finding: status } } }
    let approverOn = false;

    function nextAfter(pid) {
        const order = readyOrder();          // the approving patient is no longer in it
        const all = doneOrder.filter(x => patients.has(x));
        const at = all.indexOf(pid);
        for (let i = at + 1; i < all.length; i++) if (order.includes(all[i])) return all[i];
        return order[0] || null;
    }

    let pvDlg = null;
    function closePvDlg() { if (pvDlg) { pvDlg.el.remove(); pvDlg = null; } }
    function pvConfirm(opts) {
        closePvDlg();
        const ov = document.createElement('div');
        ov.id = 'mias-pv-dlg';
        ov.innerHTML = '<div class="dlg-card' + (opts.warn ? ' warn' : '') + '" role="dialog" aria-modal="true">' +
            '<div class="dlg-hd"><span>' + (opts.warn ? '⚠️ ' : '✅ ') + esc(opts.title) + '</span></div>' +
            (opts.warn ? '<div class="dlg-warn">' + esc(opts.warn) + '</div>' : '') +
            '<div class="dlg-body">' + opts.bodyHtml + '</div>' +
            '<div class="dlg-ft"><span class="dlg-hint">' + (opts.hint || 'Press <b>Space</b> or click <b>OK</b> to approve · <b>Esc</b> to cancel') + '</span>' +
            '<div class="dlg-btns"><button type="button" class="dlg-cancel">Cancel</button>' +
            '<button type="button" class="dlg-ok' + (opts.danger ? ' danger' : (opts.warn ? ' warn' : '')) + '">' + esc(opts.okText || 'OK — Approve') + '</button></div></div></div>';
        const accept = () => {
            let val;
            if (opts.validate) { val = opts.validate(ov); if (val == null) return; }
            const fn = opts.onOk; closePvDlg(); fn(val);
        };
        ov.addEventListener('click', (e) => {
            if (e.target === ov || e.target.closest('.dlg-cancel')) closePvDlg();
            else if (e.target.closest('.dlg-ok')) accept();
        });
        document.body.appendChild(ov);
        const dlgCard = ov.querySelector('.dlg-card');
        const dlgHd = ov.querySelector('.dlg-hd');
        if (dlgCard && dlgHd) {
            dlgHd.title = 'Drag to move dialog';
            _miasMakeDraggable(dlgCard, { handle: dlgHd, useTransform: true });
        }
        pvDlg = { el: ov, accept, cancel: closePvDlg };
        const first = (opts.focus && ov.querySelector(opts.focus)) || ov.querySelector('.dlg-ok');
        if (first) first.focus();
    }

    // Clinical group ordering: LFT -> RFT -> TFT -> Electrolytes -> Glucose -> Lipid -> Cardiac -> Pancreatic -> Iron & Vitamins -> Hormones -> Markers -> Body Fluids -> Other
    const PV_GROUPS = [
        { order: 11, name: 'Body Fluids', pats: [/\b(csf|pleural|ascitic|synovial|pericardial|peritoneal|body\s*fluid|stone\s*analysis|abg)\b|^fluid\b/i] },
        { order: 6, name: 'Cardiac', pats: [/\bcardiac\s*profile\b/i, /\btrop/i, /\bck[\s-]*mb\b/i, /\b(cpk|creatin(?:e|ine)\s*kinase)\b/i, /\b(nt[\s-]*pro[\s-]*bnp|bnp)\b/i, /\bldh\b|lactate\s*dehydrogenase/i, /homocyste?ine/i] },
        { order: 0, name: 'LFT', pats: [/\b(liver\s*function|lft)\b/i, /\b(total\s*bilirubin|bilirubin\s*total)\b/i, /\b(direct\s*bilirubin|bilirubin\s*direct)\b/i, /bilirubin/i, /\b(sgot|ast)\b|oxaloacetic/i, /\b(sgpt|altv?)\b|pyruvic/i, /\b(alkaline\s*phosphatase|alkp|alp)\b/i, /\bggt\b|gamma[\s-]*glutam/i, /\btotal\s*protein\b/i, /\balbumin\b/i, /\b(globulin|a\s*\/\s*g)\b/i, /\b(bile\s*acid|tba)\b/i, /\bammonia\b/i] },
        { order: 1, name: 'RFT', pats: [/\b(renal\s*function|rft|kft)\b/i, /\b(urea|bun)\b/i, /creatinine\s*clearance|\begfr\b/i, /protein\s*creat\w*\s*ratio|\bpcr\b/i, /microalbumin/i, /creatinine/i, /uric\s*acid/i, /urine.*(?:protein|creatin|urea|uric)|24\s*hrs?\s*urine\s*(?:protein|creatin|urea|uric)/i, /osmolality|urobilinogen/i] },
        { order: 2, name: 'TFT', pats: [/\b(thyroid\s*profile|tft)\b/i, /\b(free\s*t3|f[\s-]*t3)\b|triiodothyronine/i, /\btotal\s*t3\b|\bt3\b/i, /\b(free\s*t4|f[\s-]*t4)\b|thyroxine/i, /\btotal\s*t4\b|\bt4\b/i, /\btsh\b/i, /\banti[\s-]*(?:tpo|tg|tsh)\b/i] },
        { order: 3, name: 'Electrolytes', pats: [/\belectrolytes?\b/i, /\bsodium\b|\bna\+?\b/i, /\bpotassium\b|\bpottasium\b|\bk\+?\b/i, /\bchloride\b/i, /bi[\s-]*carbonate|\bhco3\b/i, /\bcalcium\b/i, /\bphosphor/i, /\bmagnesium\b/i, /\blithium\b/i] },
        { order: 4, name: 'Glucose', pats: [/\b(fbs|fasting\s*(?:blood\s*)?(?:sugar|glucose)|glucose\s*\(fasting\))\b/i, /\b(ppbs|post\s*prandial)\b/i, /\b(rbs|random\s*(?:blood\s*)?(?:sugar|glucose)|glucose\s*\(random\))\b/i, /\b(hba1c|hb\s*a1c|glyco(?:sylated)?\s*h)/i, /\b(ogtt|gtt|glucose\s*(?:tolerance|challenge|profile))\b/i, /\b(insulin|c[\s-]*peptide)\b/i] },
        { order: 5, name: 'Lipid', pats: [/\blipid\b/i, /^(?!.*\b(?:hdl|ldl|vldl|ratio)\b).*\bcholesterol\b/i, /triglycerides?/i, /^(?!.*\bratio\b).*\bhdl\b/i, /\bldl\b/i, /\bvldl\b/i, /cholesterol.*hdl.*ratio|lipoprotein/i] },
        { order: 7, name: 'Pancreatic', pats: [/\bpancrea/i, /\bamylase\b/i, /\blipase\b/i] },
        { order: 8, name: 'Iron & Vitamins', pats: [/\biron\b|\btibc\b/i, /\btransferrin\b/i, /\bferritin\b/i, /\bvitamin\b/i, /\bfolic\b/i, /\bcopper\b/i] },
        { order: 9, name: 'Hormones', pats: [/\bfertility\b/i, /\blh\b/i, /\bfsh\b/i, /\bprolactin\b/i, /\bestradiol\b|\bestriol\b/i, /\bprogesterone\b/i, /\btestosterone\b/i, /\b(bhcg|hcg|chorionic)\b/i, /\bamh\b|\binhibin\b/i, /\bcortisol\b/i, /\b(ipth|parathyroid|pth)\b/i, /growth\s*hormone|\bacth\b|\baldosterone\b|\bmetanephrines?\b|\bvma\b|triple\s*marker|\bplgf\b/i] },
        { order: 10, name: 'Markers', pats: [/\bpsa\b/i, /\bcea\b/i, /\bca[\s-]*125\b/i, /\bca[\s-]*19/i, /\bafp\b|fo?etal\s*protein/i, /\bcrp\b/i, /\bada\b/i, /\berythropoietin\b|\bhapt|\bprotein\s*s\b|\bace\b|acid\s*phosphatase|\blactate\b|\balcohol\b/i] }
    ];
    function matchGroupText(text) {
        const t = String(text || '').trim();
        if (!t) return null;
        for (const g of PV_GROUPS) {
            for (let i = 0; i < g.pats.length; i++) {
                if (g.pats[i].test(t)) {
                    const urineOff = (g.order === 3 || g.order === 1) && /\b(urine|spot|24\s*hrs?)\b/i.test(t) ? 20 : 0;
                    return { order: g.order, name: g.name, sub: i + urineOff };
                }
            }
        }
        return null;
    }
    function testGroupInfo(title, findings) {
        let m = matchGroupText(title);
        if (!m && findings && findings.length) {
            for (const f of findings) {
                m = matchGroupText(f.name);
                if (m) break;
            }
        }
        return m || { order: 12, name: 'Other', sub: 999 };
    }
    function reportSortInfo(r) {
        const res = results[r.key];
        return testGroupInfo(r.title || (r.key || '').split(' | ')[0], res && res.findings);
    }
    function compareReports(a, b) {
        const ga = reportSortInfo(a), gb = reportSortInfo(b);
        return ga.order - gb.order || ga.sub - gb.sub || String(a.title || '').localeCompare(String(b.title || ''));
    }

    function fmtConfirmRows(keys, want) {
        return keys.filter(k => {
            const g = keyGrade(k);
            return g && g !== 'Normal';
        }).slice().sort((ka, kb) => {
            const ra = results[ka], rb = results[kb];
            const ga = testGroupInfo(ka.split(' | ')[0], ra && ra.findings);
            const gb = testGroupInfo(kb.split(' | ')[0], rb && rb.findings);
            return ga.order - gb.order || ga.sub - gb.sub || ka.localeCompare(kb);
        }).map(k => {
            const res = results[k] || {};
            const grade = keyGrade(k);
            const isCrit = /Critic/i.test(grade), isAb = !isCrit && grade && grade !== 'Normal';
            const allF = res.findings || [];
            const abF = allF.filter(f => want[k][f.name] && want[k][f.name] !== 'Normal');
            const showF = abF.length ? abF : allF;
            const fTxt = showF.map(f => esc(f.name) + ' <b>' + esc(f.value) + '</b> → ' + esc(want[k][f.name])).join(', ');
            return '<div class="dlg-row' + (isCrit ? ' crit' : (isAb ? ' ab' : '')) + '"><b>' + esc(k.split(' | ')[0]) + '</b>' +
                (grade && grade !== 'Normal' ? ' <span class="dlg-tag">' + esc(grade) + '</span>' : '') +
                '<div class="dlg-f">' + fTxt + '</div></div>';
        }).join('');
    }
    function fmtConfirmJobs(jobs) {
        return jobs.map(j => {
            const rows = fmtConfirmRows(j.keys, j.want);
            return rows ? '<div class="dlg-pt">' + esc(j.p.name || j.pid) + '</div>' + rows : '';
        }).join('');
    }

    function approvePatient(pid) {
        const p = patients.get(pid);
        if (!p || p.state === 'approving') return;
        const keys = p.reports.map(r => r.key).filter(isTicked);
        if (!keys.length) return;
        const want = {}, values = {};
        keys.forEach(k => {
            want[k] = {}; values[k] = {};
            results[k].findings.forEach(f => { want[k][f.name] = wanted(k, f); values[k][f.name] = f.value; });
        });
        const hasAb = keys.some(k => { const g = keyGrade(k); return g && g !== 'Normal'; });
        const run = () => {
            keys.forEach(k => approvingKeys.add(k));
            p.state = 'approving';
            approveQueue.push({ pid, keys, want, values });
            setFocus(nextAfter(pid));            // the next patient comes up straight away
            renderBar();
            runApprovals();
        };
        if (!hasAb) return run();
        pvConfirm({
            title: 'Approve ' + keys.length + ' report' + (keys.length === 1 ? '' : 's') + ' for ' + (p.name || pid) + '?',
            warn: 'Warning: Includes abnormal or critical report(s). Showing abnormal only — review carefully before approving.',
            bodyHtml: fmtConfirmRows(keys, want),
            onOk: run
        });
    }

    function approveGroup(pids) {
        const jobs = [];
        for (const pid of (pids || activePage())) {
            const p = patients.get(pid);
            if (!p || p.state === 'approving') continue;
            const keys = p.reports.map(r => r.key).filter(isTicked);
            if (!keys.length) continue;
            const want = {}, values = {};
            keys.forEach(k => {
                want[k] = {}; values[k] = {};
                results[k].findings.forEach(f => { want[k][f.name] = wanted(k, f); values[k][f.name] = f.value; });
            });
            jobs.push({ pid, p, keys, want, values });
        }
        if (!jobs.length) return;
        const hasAb = jobs.some(j => j.keys.some(k => { const g = keyGrade(k); return g && g !== 'Normal'; }));
        const run = () => {
            jobs.forEach(j => {
                j.keys.forEach(k => approvingKeys.add(k));
                j.p.state = 'approving';
                approveQueue.push({ pid: j.pid, keys: j.keys, want: j.want, values: j.values });
            });
            setFocus(nextAfter(jobs[jobs.length - 1].pid));
            renderBar();
            runApprovals();
        };
        if (!hasAb) return run();
        const totalKeys = jobs.reduce((s, j) => s + j.keys.length, 0);
        pvConfirm({
            title: 'Approve ' + totalKeys + ' report' + (totalKeys === 1 ? '' : 's') + ' across ' + jobs.length + ' patient' + (jobs.length === 1 ? '' : 's') + '?',
            warn: 'Warning: Includes abnormal or critical report(s). Showing abnormal only — review carefully before approving.',
            bodyHtml: fmtConfirmJobs(jobs),
            onOk: run
        });
    }

    // ---------- keep the site's hidden list short ----------
    // The site draws every pending report (800+) and, because its rows are tied to their
    // position, rebuilds all of them whenever one leaves: 2-3 s of frozen page per approval,
    // and again on each of its own background refreshes. While the panel covers the site's
    // list, the site's own search box keeps that list down to one patient. The search only
    // filters what is already loaded, so no report is lost, and it is cleared before the
    // original page is shown. The fetcher works in its own copy and is not affected.
    const SLIM_MIN = 40;
    let slimQ = '';
    const canSlim = () => !IS_FETCHER && useFetcher && fetchStatus.ok && !showSite && !!window.__miasPvActive;
    function markSlim(on) {
        const root = document.getElementById('mias-pv');
        if (root) root.classList.toggle('slim', on);   // also hides a card the site has just rebuilt
    }
    async function slimTo(pid) {
        if (!canSlim() || !searchBox()) return;
        siteTotal();                                    // remember the full count first
        slimQ = pid;
        markSlim(true);
        if (searchBox().value !== pid) await searchFor(pid, 1500);
    }
    function slimIdle() {
        if (!canSlim() || approverOn) return;
        const box = searchBox();
        if (!box) return;
        const n = siteRowButtons().length;
        let next = '';
        if (!box.value) {
            if (n <= SLIM_MIN) return;
            next = (allRows()[0] || {}).pid || '';
        } else {
            if (box.value !== slimQ) return;
            markSlim(true);
            if (n) return;
            // That patient has nothing left: move on to another one, or show the full list again.
            const ids = Array.from(new Set([focusPid].concat(doneOrder, Array.from(patients.keys())).filter(Boolean)));
            next = ids[ids.indexOf(slimQ) + 1] || '';
        }
        if (next) { siteTotal(); markSlim(true); }
        slimQ = next;
        setSearch(next);
    }
    function unslim(showing) {
        markSlim(false);
        const box = searchBox();
        if (box && box.value && (box.value === slimQ || (showing && /^\d{10,}$/.test(box.value)))) setSearch('');
        slimQ = '';
    }

    async function runApprovals() {
        if (approverOn) return;
        approverOn = true;
        try {
            while (approveQueue.length) {
                const job = approveQueue.shift();
                const p = patients.get(job.pid);
                if (!p) continue;
                approving = job.pid;
                renderBar();
                // Let the current fetch pause, but never wait more than 2 s for it.
                for (const until = Date.now() + STUCK_MS; !workerIdle && Date.now() < until;) await sleep(100);
                const out = [];
                let requeued = false;
                try {
                    await slimTo(job.pid);
                    if (!allRows().some(r => r.pid === job.pid)) await ensurePatientLoaded(job.pid, 8);
                    if (!allRows().some(r => r.pid === job.pid)) {
                        // Patient not found across search/initial pages: move on to the next patient
                        // and come back to this one at the end to scan deeper pages.
                        if (!job.notFound) {
                            approveQueue.push(Object.assign({}, job, { notFound: true }));
                            requeued = true;
                            continue;
                        }
                        // Second time: deeper pagination scan before giving up.
                        await clearSearch(4000);
                        await ensurePatientLoaded(job.pid, 35);
                    }
                    const sent = [], stuck = [];
                    let stopped = false;
                    const doOne = (key) => job.reject ? rejectOne(key, job.reject) : approveOne(key, job.want[key], job.values && job.values[key]);
                    const okRes = (r) => r === 'approved' || r === 'sent' || r === 'rejected';
                    for (let i = 0; i < job.keys.length; i++) {
                        const key = job.keys[i];
                        p.progress = (job.reject ? 'rejecting ' : '') + (i + 1) + '/' + job.keys.length;
                        renderBar();
                        // On the retry, a stuck report the site accepted late has left the pending list.
                        if (job.retry && !findRow(key)) { sent.push(key); markApproved([key]); continue; }
                        const r = await doOne(key);
                        if (okRes(r)) { sent.push(key); markApproved([key]); continue; }
                        if (isStuck(r)) { stuck.push(key); continue; } // stuck > 2 s: try the next report
                        out.push(key.split(' | ')[0] + ': ' + r);
                        stopped = true;
                        break; // stop on anything unexpected
                    }
                    // Stuck reports get one more try, but only after every other queued patient,
                    // so a slow report never holds up the next one.
                    if (stuck.length && !stopped && !job.retry) {
                        approveQueue.push(Object.assign({}, job, { keys: stuck, retry: true }));
                        requeued = true;
                    } else {
                        stuck.forEach(key => out.push(key.split(' | ')[0] + ': ' + (stopped ? 'skipped (was stuck)' : 'still stuck after retry')));
                    }
                    markApproved(sent);
                    const verb = job.reject ? 'rejected' : 'approved';
                    for (const key of sent) {
                        out.unshift(key.split(' | ')[0] + ': ' + verb);
                        p.reports = p.reports.filter(x => x.key !== key);
                        delete results[key]; delete chosen[key];
                        if (!job.reject) approvedCount++;
                        knownTotal = Math.max(0, knownTotal - 1);
                    }
                } finally {
                    approving = null;
                    if (!requeued) job.keys.forEach(k => approvingKeys.delete(k));
                    if (job.reject && !requeued) job.keys.forEach(k => rejecting.delete(k));
                }
                if (requeued) {
                    // Reports approved so far leave the card; the patient waits for the retry.
                    if (p.reports.length) renderCard(p, true); else { patients.delete(job.pid); removeCard(job.pid); }
                    if (paramMode) renderParamView();
                    renderBar();
                    continue;
                }
                const done = out.filter(x => /: (approved|rejected)$/.test(x)).length;
                const allOk = done === job.keys.length;
                if (!p.reports.length) {
                    patients.delete(job.pid);
                    const i = doneOrder.indexOf(job.pid); if (i >= 0) doneOrder.splice(i, 1);
                    removeCard(job.pid);
                } else if (job.reject) {
                    // A rejection never hides the patient; their other reports stay as they were.
                    if (p.state !== 'approving') p.state = 'done';
                    msgs[job.pid] = allOk ? 'Rejected 1 report; the rest are still pending.' : 'Reject failed: ' + out.join(' | ');
                    renderCard(p, true);
                } else {
                    // Something failed, or unticked/other-parameter reports remain: the patient stays ready.
                    p.state = 'done';
                    msgs[job.pid] = allOk ? 'Approved ' + done + '; remaining report(s) are still pending.' : out.join(' | ');
                    renderCard(p, true);
                }
                if (paramMode) renderParamView();
                else if (!focusPid) ensureFocus(); else { applyFilter(); renderNav(); }
                renderBar();
                if (job.reject) showMiasToast(allOk ? '🚫 Rejected report for ' + (p.name || job.pid) : '⚠️ Could not reject for ' + (p.name || job.pid) + ': ' + out.join(' | '), allOk);
                else showMiasToast((allOk ? '✅ Approved ' : '⚠️ Approved only ') + done + '/' + job.keys.length +
                    ' report(s) for ' + (p.name || job.pid) + (allOk ? '' : ': open the patient to see why'), allOk);
            }
        } finally {
            approverOn = false;
            approving = null;
            slimIdle();
            renderBar();
        }
    }

    // ---------- layout ----------
    function siteCard() {
        const scope = pvScope();
        const row = (allRows()[0] || {}).btn || scope.querySelector('button[aria-pressed]');
        const box = searchBox();
        const ab = approveButton();
        const start = row || box;
        if (!start || !ab) return null;
        let el = start.parentElement;
        while (el && el !== scope && el !== document.body && !el.contains(ab)) el = el.parentElement;
        return el && el !== document.body ? el : null;
    }

    function css() {
        if (document.getElementById('mias-pv-css')) return;
        const s = document.createElement('style');
        s.id = 'mias-pv-css';
        s.textContent = [
            '.mias-site-hidden,#mias-pv.slim+*{position:fixed !important;left:-12000px !important;top:0 !important;width:1200px !important;height:900px !important;opacity:0 !important;pointer-events:none !important}',
            '.mias-site-hidden .hidden.lg\\:flex,#mias-pv.slim+* .hidden.lg\\:flex{display:flex !important}',
            '#mias-pv{--pv-card:var(--surface-card,#fff);--pv-alt:var(--surface-alt,#f4f7fb);--pv-head:var(--surface-primary,#eff6ff);--pv-elev:var(--surface-elevated,#eef2f9);--pv-text:var(--text-primary,#0f172a);--pv-sub:var(--text-secondary,#475569);--pv-muted:var(--text-muted,#94a3b8);--pv-line:var(--border-subtle,#e5eaf2);--pv-line2:var(--border-default,#cfd9e6);--pv-input:var(--surface-input,#fff);--pv-link:var(--text-link,#2563eb);--pv-shadow:0 4px 16px rgba(15,23,42,.07);--c-green:#15803d;--c-amber:#b45309;--c-red:#b91c1c;--c-indigo:#4338ca;--c-cyan:#0e7490;--c-pink:#be185d;--c-violet:#6d28d9;--c-teal:#0f766e;--c-rose:#be123c}',
            'html.theme-dark #mias-pv{--pv-alt:var(--surface-alt,#0f172a);--pv-elev:var(--surface-elevated,#1e293b);--pv-shadow:0 4px 20px rgba(0,0,0,.4);--c-green:#4ade80;--c-amber:#fbbf24;--c-red:#f87171;--c-indigo:#a5b4fc;--c-cyan:#67e8f9;--c-pink:#f9a8d4;--c-violet:#c4b5fd;--c-teal:#5eead4;--c-rose:#fda4af}',
            '#mias-pv{font:11px system-ui,-apple-system,sans-serif;color:var(--pv-text);margin:0 auto;max-width:calc(1200px / var(--pv-zoom,1));width:100%;zoom:var(--pv-zoom,1);overflow-y:auto;overscroll-behavior:contain;scroll-padding-top:var(--pv-bar-h,64px);padding:2px 6px 10px;box-sizing:border-box}',
            '#mias-pv-font{position:fixed;right:16px;bottom:20px;z-index:10015;display:inline-flex;align-items:center;gap:2px;padding:3px 5px;border-radius:999px;background:var(--surface-card,#fff);border:1px solid var(--border-default,#cfd9e6);box-shadow:0 6px 18px rgba(15,23,42,.16);font:600 11px system-ui,-apple-system,sans-serif;color:var(--text-primary,#0f172a);user-select:none}',
            'html.theme-dark #mias-pv-font{background:var(--surface-card,#1e293b);border-color:var(--border-default,#334155);color:var(--text-primary,#f1f5f9);box-shadow:0 6px 20px rgba(0,0,0,.45)}',
            '#mias-pv-font .pv-fgrip{display:inline-flex;align-items:center;padding:0 3px;font-size:12px;line-height:1;opacity:.55;cursor:grab}',
            '#mias-pv-font button{border:0;border-radius:999px;padding:4px 8px;min-width:28px;font:700 11px system-ui,-apple-system,sans-serif;color:inherit;background:transparent;cursor:pointer;line-height:1.1;transition:background .12s ease,color .12s ease}',
            '#mias-pv-font button:hover:not(:disabled){background:rgba(79,70,229,.12);color:#4f46e5}',
            'html.theme-dark #mias-pv-font button:hover:not(:disabled){background:rgba(99,102,241,.24);color:#a5b4fc}',
            '#mias-pv-font button:disabled{opacity:.35;cursor:default}',
            '#mias-pv-font button.pv-fpct{min-width:42px;font-size:10.5px;font-weight:700;opacity:.85}',
            '#mias-pv .pv-bar{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;margin-bottom:6px;padding:5px 10px;border-radius:12px;background:var(--pv-card);border:1px solid var(--pv-line2);box-shadow:var(--pv-shadow)}',
            '#mias-pv .pv-bar b{font-size:12.5px}',
            '#mias-pv .pv-bar .st{flex:1 1 100%;order:10;color:var(--pv-sub);font-size:10.5px;line-height:14px;height:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
            '#mias-pv .pv-bar .now{color:var(--pv-link);font-weight:600}',
            '#mias-pv .pv-nav{margin-left:auto;display:inline-flex;align-items:center;gap:6px}',
            // The phone app restyles every table, row and cell; keep the patient view's own look.
            '#mias-pv tr{background:transparent !important;transition:background .12s ease}',
            '#mias-pv tbody tr:hover{background:rgba(99,102,241,.04) !important}',
            '#mias-pv th{background:var(--pv-elev) !important;color:var(--pv-sub) !important;font-size:9px !important;font-weight:700 !important;letter-spacing:.05em;text-transform:uppercase;text-align:left;padding:4px 8px !important;border-bottom:1px solid var(--pv-line2)}',
            '#mias-pv td{font-size:10.5px !important;padding:2px 8px !important;line-height:1.25 !important;border-top:0 !important;border-bottom:1px solid var(--pv-line);vertical-align:middle;color:var(--pv-text)}',
            '#mias-pv tr:last-child td{border-bottom:0}',
            '#mias-pv .mias-scroll{margin-left:26px}',
            '#mias-pv .pv-nav .pos{font-size:10.5px;font-weight:700;color:var(--pv-text);white-space:nowrap}',
            '#mias-pv .pv-nav button{min-width:30px;font-size:13px !important;line-height:1;padding:3px 8px !important}',
            '#mias-pv .pv-bar .cnt{font-size:11px;color:var(--pv-text)}',
            '#mias-pv .pv-bar .ok{color:var(--c-green);font-weight:700}',
            '#mias-pv .pv-q{flex:0 1 240px;min-width:160px;border:1px solid var(--pv-line2) !important;border-radius:10px !important;padding:5px 9px !important;font-size:11px !important;background:var(--pv-input) !important;color:var(--pv-text) !important}',
            '#mias-pv .pv-none,#mias-pv .pv-empty{padding:24px;text-align:center;color:var(--pv-sub);background:var(--pv-card);border:1px solid var(--pv-line2);border-radius:16px;margin-bottom:12px}',
            '#mias-pv button.pv-b{border:1px solid var(--pv-line2);border-radius:10px;padding:5px 10px;font-weight:600;font-size:10.5px;cursor:pointer;background:var(--pv-elev);color:var(--pv-text);transition:background .15s ease,border-color .15s ease}',
            '#mias-pv button.pv-b:hover:not(:disabled){border-color:var(--pv-link);color:var(--pv-link)}',
            '#mias-pv button.pv-b:disabled{opacity:.45;cursor:default}',
            '#mias-pv button.pv-mode.on{background:linear-gradient(135deg,#4f46e5,#2563eb);color:#fff;border-color:transparent}',
            '#mias-pv .pv-gwrap{position:relative;display:inline-flex;align-items:center}',
            '#mias-pv button.pv-gbtn.on{border-color:var(--pv-link);color:var(--pv-link)}',
            '#mias-pv .pv-gpop{position:absolute;top:calc(100% + 6px);right:0;z-index:20;width:230px;padding:10px 12px;border-radius:12px;background:var(--pv-card);border:1px solid var(--pv-line2);box-shadow:0 10px 28px rgba(15,23,42,.2);display:none;flex-direction:column;gap:8px}',
            'html.theme-dark #mias-pv .pv-gpop{box-shadow:0 10px 30px rgba(0,0,0,.5)}',
            '#mias-pv .pv-gpop.on{display:flex}',
            '#mias-pv .pv-gpop-hd{display:flex;align-items:center;justify-content:space-between;font-size:10.5px;font-weight:700;color:var(--pv-text)}',
            '#mias-pv .pv-gpop-val{background:rgba(79,70,229,.12);color:var(--c-indigo);padding:1px 7px;border-radius:999px;font-size:10px;font-weight:700}',
            '#mias-pv .pv-gslider{width:100%;accent-color:#4f46e5;cursor:pointer;margin:0}',
            '#mias-pv .pv-gpresets{display:flex;gap:4px}',
            '#mias-pv .pv-gpresets button{flex:1;border:1px solid var(--pv-line2);border-radius:7px;padding:3px 0;font:600 9.5px system-ui,sans-serif;background:var(--pv-elev);color:var(--pv-text);cursor:pointer}',
            '#mias-pv .pv-gpresets button:hover,#mias-pv .pv-gpresets button.on{border-color:var(--pv-link);color:var(--pv-link)}',
            '#mias-pv .pv-pbar{display:none;flex-wrap:wrap;gap:6px;margin-bottom:8px;padding:7px 10px;border-radius:12px;background:var(--pv-card);border:1px solid var(--pv-line2)}',
            '#mias-pv .pv-pbar.on{display:flex}',
            '#mias-pv .pv-pchip{border:1px solid var(--pv-line2);border-radius:999px;padding:3px 9px;font:600 10px system-ui,sans-serif;background:var(--pv-elev);color:var(--pv-text);cursor:pointer;display:inline-flex;align-items:center;gap:4px}',
            '#mias-pv .pv-pchip:hover{border-color:var(--pv-link);color:var(--pv-link)}',
            '#mias-pv .pv-pchip.on{background:linear-gradient(135deg,#4f46e5,#2563eb);color:#fff;border-color:transparent}',
            '#mias-pv .pv-pchip .n{opacity:.8;font-size:9px;font-weight:700}',
            '#mias-pv .pv-pgrp-lbl{display:inline-flex;align-items:center;font:800 9px system-ui,sans-serif;letter-spacing:.05em;text-transform:uppercase;color:var(--pv-link);background:rgba(79,70,229,.08);border:1px solid rgba(79,70,229,.22);border-radius:999px;padding:2px 7px;align-self:center}',
            'html.theme-dark #mias-pv .pv-pgrp-lbl{background:rgba(99,102,241,.18);border-color:rgba(129,140,248,.32)}',
            '#mias-pv .pv-pgrid{display:none;flex-direction:column;gap:5px}',
            '#mias-pv .pv-pgrid.on{display:flex}',
            '#mias-pv .pv-grid{display:flex;flex-direction:column;gap:12px}',
            '#mias-pv .pv-grid:has(.pv-blk.in-grp){gap:5px}',
            '#mias-pv .pv-grp{position:sticky;bottom:8px;z-index:4;display:none;align-items:center;justify-content:space-between;gap:10px;margin-top:8px;padding:6px 12px;border-radius:12px;background:var(--pv-card);border:1px solid rgba(99,102,241,.35);color:var(--pv-text);font-size:11px;font-weight:600;box-shadow:0 -4px 16px rgba(15,23,42,.12)}',
            '#mias-pv .pv-grp::before{content:"";position:absolute;inset:0;border-radius:inherit;background:linear-gradient(135deg,rgba(79,70,229,.10),rgba(14,165,233,.08));pointer-events:none}',
            '#mias-pv .pv-grp > *{position:relative}',
            '#mias-pv .pv-grp.on{display:flex;flex-wrap:wrap}',
            '#mias-pv .pv-grp .sub{color:var(--pv-sub);font-weight:500;margin-left:6px;font-size:10px}',
            '#mias-pv .pv-blk.in-grp{border-radius:10px}',
            '#mias-pv .pv-blk.in-grp .pv-foot{display:none}',
            '#mias-pv .pv-blk.in-grp .pv-top{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:4px 10px;background:linear-gradient(135deg,rgba(59,130,246,.07),var(--pv-card) 60%)}',
            '#mias-pv .pv-blk.in-grp .pv-head{padding:0;gap:7px;background:transparent;flex:0 1 auto;min-width:0}',
            '#mias-pv .pv-blk.in-grp .pv-av{width:22px;height:22px;font-size:9px;box-shadow:none}',
            '#mias-pv .pv-blk.in-grp .pv-head .nm{display:flex;flex-wrap:wrap;align-items:center;gap:5px;min-width:0}',
            '#mias-pv .pv-blk.in-grp .pv-name{font-size:11px}',
            '#mias-pv .pv-blk.in-grp .pv-meta{padding:0 !important;gap:4px}',
            '#mias-pv .pv-blk.in-grp .pv-chip{padding:1px 5px;font-size:9px}',
            '#mias-pv .pv-blk.in-grp .c-cnt,#mias-pv .pv-blk.in-grp .pv-head .pv-src{display:none}',
            '#mias-pv .pv-blk.in-grp .pv-pdx{flex:1 1 220px;min-width:160px;padding:0;border-top:0;background:transparent}',
            '#mias-pv .pv-blk.in-grp .pv-box{padding:2px 7px;font-size:10px;line-height:1.3;border-radius:6px}',
            '#mias-pv .pv-blk.in-grp .pv-reps{padding:4px 8px;gap:4px}',
            '#mias-pv .pv-blk.in-grp .pv-rep{padding:4px 8px 5px 12px;border-radius:8px;box-shadow:none}',
            '#mias-pv .pv-blk.in-grp .pv-rep .pv-rt{margin:-4px -8px 4px -8px;padding:4px 8px;gap:6px}',
            '#mias-pv .pv-blk.in-grp .pv-rt input[type=checkbox]{width:14px;height:14px;min-width:14px;min-height:14px}',
            '#mias-pv .pv-blk.in-grp .pv-rt .t{font-size:10.5px}',
            '#mias-pv .pv-blk.in-grp .pv-rt .who{font-size:9px;padding:1px 5px}',
            '#mias-pv .pv-blk.in-grp .pv-src{padding:1px 5px;font-size:8.5px}',
            '#mias-pv .pv-blk.in-grp .g{padding:1px 6px;font-size:9px}',
            '#mias-pv .pv-blk.in-grp .pv-rej{padding:2px 6px;font-size:9px}',
            '#mias-pv .pv-blk.in-grp table{margin-top:2px;border-radius:7px;font-size:10px}',
            '#mias-pv .pv-blk.in-grp thead th{padding:3px 6px !important;font-size:8.5px !important}',
            '#mias-pv .pv-blk.in-grp td{font-size:10px !important;padding:2px 6px !important}',
            '#mias-pv .pv-chk-col{width:28px;text-align:center !important;padding-left:6px !important;padding-right:4px !important}',
            '#mias-pv .pv-chk-col input[type=checkbox]{width:14px;height:14px;min-width:14px;min-height:14px;accent-color:#16a34a;cursor:pointer;margin:0;vertical-align:middle}',
            '#mias-pv tbody tr.pv-unticked{opacity:.42}',
            '#mias-pv tbody tr.pv-unticked td.fn{text-decoration:line-through}',
            '#mias-pv tbody tr.pv-rep-sep td{border-top:1px solid var(--pv-line2) !important}',
            '#mias-pv tbody tr.pv-grp-row td{padding:3px 8px !important;background:var(--pv-elev) !important;border-top:1px solid var(--pv-line2) !important;border-bottom:1px solid var(--pv-line) !important}',
            '#mias-pv tbody tr.pv-grp-row:first-child td{border-top:0 !important}',
            '#mias-pv .pv-gbadge{display:inline-block;font:800 9px system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--c-indigo)}',
            '#mias-pv tbody tr.pv-note-row td{padding:2px 8px 4px !important;background:var(--pv-alt) !important;border-bottom:1px solid var(--pv-line)}',
            '#mias-pv .pv-foot-btns,#mias-pv .pv-grp-btns{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap}',
            '#mias-pv .pv-untick{border:1px solid var(--pv-line2);border-radius:999px;padding:5px 12px;font:600 10.5px system-ui,sans-serif;color:var(--pv-text);background:var(--pv-elev);cursor:pointer;transition:border-color .15s ease,color .15s ease}',
            '#mias-pv .pv-untick:hover:not(:disabled){border-color:#dc2626;color:#dc2626}',
            '#mias-pv .pv-untick:disabled{opacity:.45;cursor:default}',
            '#mias-pv .pv-blk.in-grp span.val{min-width:30px;padding:1px 6px;font-size:10px}',
            '#mias-pv .pv-blk.in-grp select,#mias-pv .pv-blk.in-grp .mias-select-trigger{height:22px !important;min-height:22px !important;padding:1px 5px !important;font-size:10px !important;border-radius:6px !important}',
            // Remove the outer report wrapper box (.pv-rep + its header strip .pv-rt), keeping patient details, summary boxes, and findings table
            '#mias-pv .pv-rt{display:none !important}',
            '#mias-pv .pv-rep{padding:0 !important;background:transparent !important;border:0 !important;border-radius:0 !important;box-shadow:none !important;overflow:visible !important}',
            '#mias-pv .pv-rep::before{display:none !important}',
            '#mias-pv .pv-rep table{margin:0 !important}',
            '#mias-pv .pv-rep .pv-boxes{padding:0 0 6px !important}',
            // Patient card: non-sticky header so reports are never hidden behind patient details
            '#mias-pv .pv-blk{background:var(--pv-card);border:1px solid var(--pv-line2);border-radius:18px;box-shadow:var(--pv-shadow);overflow:hidden;flex:none}',
            '#mias-pv .pv-blk.busy{opacity:.7;pointer-events:none}',
            '#mias-pv .pv-top{position:relative;z-index:1;background:var(--pv-card);border-bottom:1px solid var(--pv-line2)}',
            '#mias-pv .pv-head{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:7px 12px;background:linear-gradient(135deg,rgba(59,130,246,.09),rgba(99,102,241,.05) 55%,var(--pv-card))}',
            'html.theme-dark #mias-pv .pv-head{background:linear-gradient(135deg,rgba(59,130,246,.16),rgba(99,102,241,.08) 55%,var(--pv-card))}',
            '#mias-pv .pv-av{flex:none;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;font:700 11px system-ui,sans-serif;color:#fff;background:linear-gradient(135deg,#4f46e5,#0ea5e9);box-shadow:0 2px 8px rgba(79,70,229,.25)}',
            '#mias-pv .pv-head .nm{flex:1;min-width:200px}',
            '#mias-pv .pv-name{font-size:13px;font-weight:700;color:var(--pv-text);text-decoration:none}',
            '#mias-pv .pv-name:hover{color:var(--pv-link);text-decoration:underline}',
            '#mias-pv .pv-name .ext{font-size:10px;opacity:.55}',
            '#mias-pv .pv-meta{display:flex;flex-wrap:wrap;gap:4px;padding:3px 0 0}',
            '#mias-pv .pv-chip{display:inline-flex;align-items:center;gap:3px;border-radius:999px;padding:1px 7px;font-size:9.5px;font-weight:600;white-space:nowrap;border:1px solid transparent}',
            '#mias-pv .c-id{background:rgba(99,102,241,.12);color:var(--c-indigo);border-color:rgba(99,102,241,.22)}',
            '#mias-pv .c-age{background:rgba(6,182,212,.12);color:var(--c-cyan);border-color:rgba(6,182,212,.24)}',
            '#mias-pv .c-sex{background:rgba(236,72,153,.12);color:var(--c-pink);border-color:rgba(236,72,153,.24)}',
            '#mias-pv .c-cnt{background:rgba(100,116,139,.12);color:var(--pv-sub);border-color:rgba(100,116,139,.22)}',
            '#mias-pv .pv-src{display:inline-flex;align-items:center;gap:3px;border-radius:999px;padding:1px 6px;font-size:8.5px;font-weight:700;letter-spacing:.02em;white-space:nowrap;border:1px solid}',
            '#mias-pv .s-lis{background:rgba(16,185,129,.12);color:var(--c-green);border-color:rgba(16,185,129,.35)}',
            '#mias-pv .s-man{background:rgba(245,158,11,.14);color:var(--c-amber);border-color:rgba(245,158,11,.38)}',
            '#mias-pv .pv-fmeta{display:inline-flex;flex-wrap:wrap;align-items:center;gap:4px;margin-left:6px;vertical-align:middle}',
            '#mias-pv .pv-by{display:inline-flex;align-items:center;gap:3px;border-radius:999px;padding:1px 6px;font-size:9px;font-weight:600;color:var(--pv-sub);background:rgba(100,116,139,.11);border:1px solid rgba(100,116,139,.20);max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
            '#mias-pv .pv-pdx{padding:5px 12px 6px;background:var(--pv-card);border-top:1px solid var(--pv-line)}',
            '#mias-pv .pv-boxes{display:grid;gap:4px;padding:4px 0 2px}',
            '#mias-pv .pv-pdx.pv-boxes{padding:5px 12px 6px}',
            '#mias-pv details.pv-box{border-radius:10px;padding:4px 9px;border:1px solid;font-size:10px;line-height:1.4}',
            '#mias-pv details.pv-box > summary{display:flex;align-items:center;gap:6px;cursor:pointer;list-style:none;user-select:none;min-width:0}',
            '#mias-pv details.pv-box > summary::-webkit-details-marker{display:none}',
            '#mias-pv details.pv-box > summary::before{content:"▸";flex:none;font-size:9.5px;opacity:.7;transition:transform .12s ease}',
            '#mias-pv details.pv-box[open] > summary::before{transform:rotate(90deg)}',
            '#mias-pv details.pv-box .lbl{flex:none;font-size:8.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase}',
            '#mias-pv details.pv-box .pv-prev{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--pv-sub);font-weight:500}',
            '#mias-pv details.pv-box[open] .pv-prev{display:none}',
            '#mias-pv details.pv-box .txt{margin-top:5px;padding-top:5px;border-top:1px dashed rgba(100,116,139,.25);color:var(--pv-text);font-weight:500;white-space:normal;overflow-wrap:anywhere}',
            '#mias-pv .b-dx{background:rgba(244,63,94,.07);border-color:rgba(244,63,94,.24);box-shadow:inset 4px 0 0 #f43f5e}#mias-pv .b-dx .lbl{color:var(--c-rose)}',
            '#mias-pv .b-ind{background:rgba(245,158,11,.08);border-color:rgba(245,158,11,.26);box-shadow:inset 4px 0 0 #f59e0b}#mias-pv .b-ind .lbl{color:var(--c-amber)}',
            '#mias-pv .b-sum{background:rgba(20,184,166,.08);border-color:rgba(20,184,166,.26);box-shadow:inset 4px 0 0 #14b8a6}#mias-pv .b-sum .lbl{color:var(--c-teal)}',
            // Report sub-cards container + tone-coded report cards
            '#mias-pv .pv-reps{display:flex;flex-direction:column;gap:5px;padding:6px 8px;background:var(--pv-alt)}',
            '#mias-pv .pv-rep{position:relative;padding:13px 16px 14px 18px;background:var(--pv-card);border:1px solid var(--pv-line2);border-radius:14px;box-shadow:0 1px 4px rgba(15,23,42,.04);overflow:hidden;transition:border-color .15s ease,box-shadow .15s ease}',
            '#mias-pv .pv-rep::before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--pv-line2)}',
            '#mias-pv .pv-rep.tone-ok{border-color:rgba(34,197,94,.28)}',
            '#mias-pv .pv-rep.tone-ok::before{background:linear-gradient(180deg,#22c55e,#10b981)}',
            '#mias-pv .pv-rep.tone-ok .pv-rt{background:linear-gradient(90deg,rgba(34,197,94,.07),transparent 65%);margin:-13px -16px 4px -14px;padding:11px 16px 10px 14px;border-bottom:1px solid rgba(34,197,94,.14)}',
            '#mias-pv .pv-rep.tone-ab{border-color:rgba(245,158,11,.36)}',
            '#mias-pv .pv-rep.tone-ab::before{background:linear-gradient(180deg,#f59e0b,#d97706)}',
            '#mias-pv .pv-rep.tone-ab .pv-rt{background:linear-gradient(90deg,rgba(245,158,11,.10),transparent 65%);margin:-13px -16px 4px -14px;padding:11px 16px 10px 14px;border-bottom:1px solid rgba(245,158,11,.18)}',
            '#mias-pv .pv-rep.tone-crit{border-color:rgba(239,68,68,.44);box-shadow:0 2px 10px rgba(239,68,68,.08)}',
            '#mias-pv .pv-rep.tone-crit::before{background:linear-gradient(180deg,#ef4444,#dc2626)}',
            '#mias-pv .pv-rep.tone-crit .pv-rt{background:linear-gradient(90deg,rgba(239,68,68,.12),transparent 70%);margin:-13px -16px 4px -14px;padding:11px 16px 10px 14px;border-bottom:1px solid rgba(239,68,68,.20)}',
            '#mias-pv .pv-rt{display:flex;align-items:center;gap:10px;padding-bottom:2px}',
            '#mias-pv .pv-rt input[type=checkbox]{width:16px;height:16px;min-width:16px;min-height:16px;accent-color:#16a34a;cursor:pointer;margin:0}',
            '#mias-pv .pv-rt .t{flex:1;font-size:12px;font-weight:700;color:var(--pv-text)}',
            '#mias-pv .pv-rt .who{color:var(--pv-sub);font-size:10px;font-weight:500;margin-left:8px;padding:1px 6px;border-radius:999px;background:rgba(100,116,139,.10)}',
            // Findings table
            '#mias-pv table{width:100%;margin:0;border-collapse:separate;border-spacing:0;border:1px solid var(--pv-line2);border-radius:10px;overflow:hidden;font-size:10.5px;background:var(--pv-card)}',
            '#mias-pv td.fn{font-weight:600}',
            '#mias-pv td.ref{color:var(--pv-sub)}',
            '#mias-pv td.valc{background:transparent !important}',
            '#mias-pv span.val{display:inline-block;min-width:34px;text-align:center;font-weight:800;font-size:10.5px !important;padding:1px 6px;border-radius:999px;background:rgba(100,116,139,.12);border:1px solid transparent}',
            '#mias-pv span.val.v-ok{color:var(--c-green);background:rgba(34,197,94,.14);border-color:rgba(34,197,94,.28)}',
            '#mias-pv span.val.v-ab{color:var(--c-amber);background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32)}',
            '#mias-pv span.val.v-crit{color:var(--c-red);background:rgba(239,68,68,.16);border-color:rgba(239,68,68,.34)}',
            '#mias-pv .fix{color:var(--c-violet);font-size:8.5px;font-weight:600;margin-top:1px}',
            '#mias-pv .muted{color:var(--pv-muted)}',
            '#mias-pv select,#mias-pv .mias-select-trigger{width:auto !important;min-width:105px;max-width:155px;height:22px !important;min-height:22px !important;line-height:20px !important;border:1px solid var(--pv-line2) !important;border-radius:7px !important;padding:0 5px !important;font-size:10px !important;background:var(--pv-input) !important;color:var(--pv-text) !important;cursor:pointer}',
            '#mias-pv select option{background:var(--pv-card);color:var(--pv-text)}',
            '#mias-pv select.chg{border-color:#8b5cf6 !important;box-shadow:0 0 0 2px rgba(139,92,246,.25)}',
            '#mias-pv .g{border-radius:999px;padding:1px 6px;font-size:9px;font-weight:700;white-space:nowrap;border:1px solid transparent}',
            '#mias-pv .g-Normal{background:rgba(34,197,94,.14);color:var(--c-green);border-color:rgba(34,197,94,.28)}',
            '#mias-pv .g-High,#mias-pv .g-Low{background:rgba(245,158,11,.16);color:var(--c-amber);border-color:rgba(245,158,11,.32)}',
            '#mias-pv .g-crit{background:rgba(239,68,68,.16);color:var(--c-red);border-color:rgba(239,68,68,.35)}',
            '#mias-pv .g-none{background:rgba(100,116,139,.14);color:var(--pv-sub);border-color:rgba(100,116,139,.22)}',
            // Footer + message
            '#mias-pv .pv-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 12px;border-top:1px solid var(--pv-line2);background:var(--pv-card)}',
            '#mias-pv .pv-foot .hint{color:var(--pv-sub);font-size:10.5px;font-weight:500}',
            '#mias-pv .pv-thumb{border:0;border-radius:999px;padding:5px 12px;font:600 11px system-ui,sans-serif;color:#fff;background:linear-gradient(135deg,#16a34a,#15803d);box-shadow:0 2px 8px rgba(22,163,74,.28);cursor:pointer;transition:transform .1s ease,box-shadow .15s ease}',
            '#mias-pv .pv-thumb:hover:not(:disabled){box-shadow:0 4px 12px rgba(22,163,74,.38);transform:translateY(-1px)}',
            '#mias-pv .pv-thumb:disabled{opacity:.5;cursor:default;box-shadow:none;background:var(--pv-line2);color:var(--pv-sub)}',
            '#mias-pv .pv-msg{display:flex;gap:6px;align-items:flex-start;padding:7px 16px;font-size:10.5px;background:rgba(59,130,246,.08);color:var(--pv-text);border-top:1px solid var(--pv-line)}',
            '#mias-pv .pv-msg::before{content:"ℹ️"}',
            '#mias-pv .pv-msg:empty{display:none}',
            // Warning / confirmation modal (supports Space or OK to approve)
            '#mias-pv-dlg{position:fixed;inset:0;z-index:10050;display:grid;place-items:center;padding:16px;background:rgba(15,23,42,.55);backdrop-filter:blur(2px)}',
            '#mias-pv-dlg .dlg-card{width:min(540px,100%);max-height:82vh;display:flex;flex-direction:column;border-radius:18px;background:var(--surface-card,#fff);color:var(--text-primary,#0f172a);border:1px solid var(--border-default,#cfd9e6);box-shadow:0 20px 50px rgba(15,23,42,.3);overflow:hidden;font:11px system-ui,-apple-system,sans-serif}',
            '#mias-pv-dlg .dlg-card.warn{border-color:rgba(245,158,11,.6)}',
            '#mias-pv-dlg .dlg-hd{padding:12px 16px;font-size:12.5px;font-weight:700;background:var(--surface-alt,#f4f7fb);border-bottom:1px solid var(--border-subtle,#e5eaf2)}',
            '#mias-pv-dlg .dlg-card.warn .dlg-hd{background:rgba(245,158,11,.14);color:#b45309}',
            'html.theme-dark #mias-pv-dlg .dlg-card.warn .dlg-hd{color:#fbbf24}',
            '#mias-pv-dlg .dlg-warn{padding:7px 16px;font-size:10.5px;font-weight:600;background:rgba(239,68,68,.10);color:#b91c1c;border-bottom:1px solid rgba(239,68,68,.2)}',
            'html.theme-dark #mias-pv-dlg .dlg-warn{color:#f87171}',
            '#mias-pv-dlg .dlg-body{padding:10px 16px;overflow-y:auto;display:flex;flex-direction:column;gap:7px}',
            '#mias-pv-dlg .dlg-pt{font-weight:700;font-size:10.5px;margin-top:3px;color:var(--text-primary,#0f172a)}',
            '#mias-pv-dlg .dlg-row{padding:7px 9px;border-radius:10px;background:var(--surface-alt,#f8fafc);border:1px solid var(--border-subtle,#e5eaf2)}',
            '#mias-pv-dlg .dlg-row.ab{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.35)}',
            '#mias-pv-dlg .dlg-row.crit{background:rgba(239,68,68,.10);border-color:rgba(239,68,68,.4)}',
            '#mias-pv-dlg .dlg-tag{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:999px;font-size:9px;font-weight:700;background:rgba(245,158,11,.2);color:#b45309}',
            '#mias-pv-dlg .dlg-row.crit .dlg-tag{background:rgba(239,68,68,.2);color:#b91c1c}',
            'html.theme-dark #mias-pv-dlg .dlg-tag{color:#fbbf24}',
            'html.theme-dark #mias-pv-dlg .dlg-row.crit .dlg-tag{color:#f87171}',
            '#mias-pv-dlg .dlg-f{margin-top:3px;font-size:10.5px;color:var(--text-secondary,#475569)}',
            '#mias-pv-dlg .dlg-ft{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 16px;border-top:1px solid var(--border-subtle,#e5eaf2);background:var(--surface-alt,#f4f7fb)}',
            '#mias-pv-dlg .dlg-hint{font-size:10px;color:var(--text-secondary,#475569)}',
            '#mias-pv-dlg .dlg-btns{display:flex;gap:8px;margin-left:auto}',
            '#mias-pv-dlg .dlg-cancel{border:1px solid var(--border-default,#cfd9e6);border-radius:999px;padding:5px 12px;font:600 10.5px system-ui,sans-serif;background:var(--surface-card,#fff);color:var(--text-primary,#0f172a);cursor:pointer}',
            '#mias-pv-dlg .dlg-ok{border:0;border-radius:999px;padding:5px 14px;font:600 10.5px system-ui,sans-serif;color:#fff;background:linear-gradient(135deg,#16a34a,#15803d);cursor:pointer}',
            '#mias-pv-dlg .dlg-ok.warn{background:linear-gradient(135deg,#d97706,#b45309)}',
            '#mias-pv-dlg .dlg-ok.danger{background:linear-gradient(135deg,#dc2626,#b91c1c)}',
            '#mias-pv-dlg .dlg-note{width:100%;box-sizing:border-box;min-height:70px;padding:7px 9px;border-radius:10px;border:1px solid var(--border-default,#cfd9e6);background:var(--surface-card,#fff);color:var(--text-primary,#0f172a);font:11px system-ui,sans-serif;resize:vertical}',
            '#mias-pv-dlg .dlg-note.bad{border-color:#dc2626;box-shadow:0 0 0 3px rgba(220,38,38,.18)}',
            '#mias-pv .pv-rej{flex:none;border:1px solid rgba(220,38,38,.45);border-radius:999px;padding:2px 8px;font:600 10px system-ui,sans-serif;color:#b91c1c;background:rgba(220,38,38,.06);cursor:pointer}',
            '#mias-pv .pv-rej:hover{background:rgba(220,38,38,.14)}',
            '#mias-pv .pv-rej.busy{cursor:default;opacity:.75}',
            'html.theme-dark #mias-pv .pv-rej{color:#f87171}',
            '@media (max-width:640px){' +
            '#mias-pv{padding:2px 0 16px}' +
            '#mias-pv .pv-bar{border-radius:12px;padding:8px 10px;gap:6px}' +
            '#mias-pv .pv-bar > b{display:none}' +
            '#mias-pv .pv-q{flex:1 1 100%;min-width:0}' +
            '#mias-pv .pv-bar .st{flex:1 1 100%;order:5}' +
            '#mias-pv .pv-blk{border-radius:12px}' +
            '#mias-pv .pv-head,#mias-pv .pv-pdx,#mias-pv .pv-foot{padding-left:12px;padding-right:12px}' +
            '#mias-pv .pv-reps{padding:10px}' +
            '#mias-pv .pv-rep{padding:10px 12px 12px 14px;border-radius:12px}' +
            '#mias-pv .pv-rep.tone-ok .pv-rt,#mias-pv .pv-rep.tone-ab .pv-rt,#mias-pv .pv-rep.tone-crit .pv-rt{margin:-10px -12px 4px -10px;padding:9px 12px 8px 10px}' +
            '#mias-pv .pv-av{width:30px;height:30px;font-size:10px}' +
            '#mias-pv table{font-size:10px}' +
            '#mias-pv th:nth-child(3),#mias-pv td:nth-child(3){display:none}' +
            '#mias-pv th,#mias-pv td{padding:5px 5px !important}' +
            '#mias-pv select{min-width:0;max-width:118px}' +
            '#mias-pv .pv-foot{flex-wrap:wrap}' +
            '#mias-pv .pv-foot .hint{width:100%}' +
            '#mias-pv .pv-thumb{width:100%;padding:8px 12px;font-size:11.5px}' +
            '}'
        ].join('\n');
        document.head.appendChild(s);
    }

    function chip(grade, flag) {
        if (!grade) return flag === 'CRITICAL' ? '<span class="g g-crit">CRITICAL</span>' : '<span class="g g-none">not checked</span>';
        const cls = /Critic/.test(grade) ? 'g-crit' : (OK_GRADES.includes(grade) ? 'g-' + grade : 'g-none');
        return '<span class="g ' + cls + '">' + esc(grade) + '</span>';
    }

    const tickCount = (p) => p.reports.filter(r => isTicked(r.key)).length;

    // Colours follow the status that will be written (your manual choice, else MIAS's),
    // so changing a dropdown recolours the value, the report's grade chip and its border.
    const stTone = (st) => !st ? '' : (/Critic/i.test(st) ? 'crit' : (st === 'Normal' ? 'ok' : 'ab'));
    function gradeOf(statuses) {
        const s = statuses.filter(Boolean);
        if (!s.length) return '';
        return s.find(x => /Critic/i.test(x)) || s.find(x => x !== 'Normal') || 'Normal';
    }
    function keyGrade(key) {
        const res = results[key];
        if (!res || !res.findings || !res.findings.length) return (res && res.grade) || '';
        return gradeOf(res.findings.map(f => wanted(key, f))) || res.grade || '';
    }
    function gradeChip(grade) {
        if (!grade) return '<span class="g g-none">not checked</span>';
        const t = stTone(grade);
        const cls = t === 'crit' ? 'g-crit' : (t === 'ok' ? 'g-Normal' : (/low/i.test(grade) ? 'g-Low' : 'g-High'));
        return '<span class="g ' + cls + '">' + esc(grade) + '</span>';
    }
    // Live recolour of one finding/report after a status dropdown changes (no redraw).
    function recolorReport(selOrEl) {
        if (!selOrEl) return;
        const tr = selOrEl.closest ? selOrEl.closest('tr') : null;
        if (tr) {
            const sel = selOrEl.matches && selOrEl.matches('select[data-f]') ? selOrEl : tr.querySelector('select[data-f]');
            const v = tr.querySelector('span.val');
            if (sel && v) { v.classList.remove('v-ok', 'v-ab', 'v-crit'); const t = stTone(sel.value); if (t) v.classList.add('v-' + t); }
        }
        const repEl = selOrEl.closest ? selOrEl.closest('.pv-rep') : null;
        if (!repEl) return;
        const sels = Array.from(repEl.querySelectorAll('select[data-f]'));
        sels.forEach(sel => {
            const v = sel.closest('tr') && sel.closest('tr').querySelector('span.val');
            if (v) { v.classList.remove('v-ok', 'v-ab', 'v-crit'); const t = stTone(sel.value); if (t) v.classList.add('v-' + t); }
        });
        const grade = gradeOf(sels.map(s => s.value));
        const t = stTone(grade) || 'none';
        repEl.classList.remove('tone-ok', 'tone-ab', 'tone-crit', 'tone-none');
        repEl.classList.add('tone-' + t);
        const chipEl = repEl.querySelector('.pv-rt > span.g');
        if (chipEl && grade) chipEl.outerHTML = gradeChip(grade);
    }

    // Where the result came from, read from "Result Summary":
    // "Imported from LIS via sync gateway" = straight from the lab system, otherwise entered by hand.
    function resultSource(res) {
        // Nothing read at all (details panel did not open): unknown, not "manual".
        if (!res || !res.case || !Object.keys(res.case).length) return '';
        return /imported\s+from\s+lis/i.test(res.case.summary || '') ? 'lis' : 'manual';
    }
    function sourceChip(res) {
        const src = resultSource(res);
        if (src === 'lis') return '<span class="pv-src s-lis" title="Result Summary: Imported from LIS via sync gateway">LIS</span>';
        if (src === 'manual') return '<span class="pv-src s-man" title="Entered manually (Not imported from LIS)">Non-LIS</span>';
        return '';
    }
    function metaBadges(res) {
        const by = res && res.by ? '<span class="pv-by" title="Processed by ' + esc(res.by) + '">👤 ' + esc(res.by) + '</span>' : '';
        const src = sourceChip(res);
        return (by || src) ? '<span class="pv-fmeta">' + by + src + '</span>' : '';
    }

    // A labelled, coloured detail box — always collapsed by default (click to expand).
    function box(kind, label, text) {
        return '<details class="pv-box b-' + kind + '"><summary title="Click to expand/collapse"><span class="lbl">' + esc(label) + '</span><span class="pv-prev">' + esc(text) + '</span></summary><div class="txt">' + esc(text) + '</div></details>';
    }

    function cardHtml(p) {
        const info = p.info || {};
        // Diagnosis shared by the patient's reports is shown once under the name.
        const sortedReports = p.reports.slice().sort(compareReports);
        const dxs = sortedReports.map(r => { const x = results[r.key]; return x && ((x.case && x.case.diagnosis) || x.dx) || ''; }).filter(Boolean);
        const patientDx = dxs.length ? dxs.sort((a, b) => dxs.filter(v => v === b).length - dxs.filter(v => v === a).length)[0] : (info.diagnosis || info.dx || '');
        const allRowsHtml = [];
        let hasAnySelectable = false;
        const distinctGroups = new Set(sortedReports.map(r => reportSortInfo(r).name)).size;
        let lastGrpName = '';
        sortedReports.forEach((r, repIdx) => {
            const gInfo = reportSortInfo(r);
            const newGroup = distinctGroups > 1 && gInfo.name !== lastGrpName;
            if (newGroup) {
                lastGrpName = gInfo.name;
                allRowsHtml.push('<tr class="pv-grp-row"><td colspan="6"><span class="pv-gbadge">' + esc(gInfo.name) + '</span></td></tr>');
            }
            const res = results[r.key];
            const can = !!(res && res.findings && res.findings.length);
            const tickedNow = isTicked(r.key);
            if (can) hasAnySelectable = true;
            const c = (res && res.case) || {};
            const dxHere = c.diagnosis || (res && res.dx) || '';
            const extraBoxes = [
                dxHere && dxHere !== patientDx ? box('dx', 'Primary Diagnosis', dxHere) : '',
                c.summary && !/imported\s+from\s+lis/i.test(c.summary) ? box('sum', 'Summary', c.summary) : ''
            ].join('');
            const sepCls = repIdx > 0 && !newGroup ? ' pv-rep-sep' : '';
            const untickedCls = can && !tickedNow ? ' pv-unticked' : '';
            if (extraBoxes) {
                allRowsHtml.push('<tr class="pv-note-row' + sepCls + '" data-key="' + esc(r.key) + '"><td colspan="6"><div class="pv-boxes">' + extraBoxes + '</div></td></tr>');
            }
            if (can) {
                const spanAttr = res.findings.length > 1 ? ' rowspan="' + res.findings.length + '"' : '';
                res.findings.forEach((f, fIdx) => {
                    const w = wanted(r.key, f);
                    const opts = (f.options.length ? f.options : ['Normal', 'Low', 'High', 'Critically Low', 'Critically High'])
                        .map(o => '<option' + (o === w ? ' selected' : '') + '>' + esc(o) + '</option>').join('');
                    const vt = stTone(w || f.mias);
                    const vcls = vt ? ' v-' + vt : '';
                    const note = f.mias && f.status && f.status !== f.mias ? '<div class="fix" title="The site still shows ' + esc(f.status) + '; approving writes the status chosen here">site had ' + esc(f.status) + '</div>' : '';
                    const mcls = !f.mias ? '' : (/Critic/.test(f.mias) ? 'g-crit' : (f.mias === 'Normal' ? 'g-Normal' : 'g-High'));
                    const chkCell = fIdx === 0
                        ? '<td class="pv-chk-col"' + spanAttr + '><input type="checkbox" class="pv-rep-chk" data-key="' + esc(r.key) + '" title="Tick / Untick ' + esc(r.title) + '"' + (tickedNow ? ' checked' : '') + '></td>'
                        : '';
                    const rowSep = fIdx === 0 && !extraBoxes ? sepCls : '';
                    const repMeta = fIdx === 0 ? metaBadges(res) : '';
                    allRowsHtml.push('<tr class="' + (rowSep + untickedCls).trim() + '" data-key="' + esc(r.key) + '">' + chkCell +
                        '<td class="fn">' + esc(f.name) + repMeta + '</td>' +
                        '<td class="valc"><span class="val' + vcls + '">' + esc(f.value) + '</span></td>' +
                        '<td class="ref">' + esc(f.ref) + '</td>' +
                        '<td>' + (f.mias ? '<span class="g ' + mcls + '">' + esc(f.mias) + '</span>' : '<span class="muted">—</span>') + '</td>' +
                        '<td><select data-key="' + esc(r.key) + '" data-f="' + esc(f.name) + '" data-orig="' + esc(f.status) + '" class="' + (w !== f.status ? 'chg' : '') + '">' + opts + '</select>' + note + '</td></tr>');
                });
            } else {
                const rowSep = !extraBoxes ? sepCls : '';
                allRowsHtml.push('<tr class="' + rowSep.trim() + '" data-key="' + esc(r.key) + '">' +
                    '<td class="pv-chk-col"><input type="checkbox" disabled></td>' +
                    '<td class="fn">' + esc(r.title) + metaBadges(res) + '</td>' +
                    '<td colspan="3"><span class="muted">No editable findings</span></td>' +
                    '<td>' + chip(res && res.grade, r.flag) + '</td></tr>');
            }
        });
        const n = tickCount(p);
        const allChecked = hasAnySelectable && n > 0 && n === p.reports.filter(r => results[r.key] && results[r.key].findings && results[r.key].findings.length && !rejecting.has(r.key) && !approvingKeys.has(r.key)).length;
        const tableHtml = allRowsHtml.length
            ? '<table class="pv-tbl"><thead><tr>' +
                '<th class="pv-chk-col"><input type="checkbox" data-act="toggle-all-pt-chk" title="Tick / Untick all reports"' + (hasAnySelectable ? '' : ' disabled') + (allChecked ? ' checked' : '') + '></th>' +
                '<th>Finding</th><th>Value</th><th>Reference</th><th>MIAS</th><th>Status</th>' +
                '</tr></thead><tbody>' + allRowsHtml.join('') + '</tbody></table>'
            : '';
        const srcs = p.reports.map(r => resultSource(results[r.key]));
        const nLis = srcs.filter(x => x === 'lis').length;
        const nMan = srcs.filter(x => x === 'manual').length;
        const age = info.age ? String(info.age).split('·').map(x => x.trim()) : [];
        const initials = String(p.name || '?').replace(/[^A-Za-z ]/g, ' ').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '?';
        return '<div class="pv-top"><div class="pv-head"><div class="pv-av" aria-hidden="true">' + esc(initials) + '</div>' +
            '<div class="nm"><a class="pv-name" href="#" data-act="profile" title="Open this patient\'s profile">' + esc(p.name || 'Patient') + ' <span class="ext">↗</span></a>' +
            '<div class="pv-meta" style="padding:6px 0 0">' +
            '<span class="pv-chip c-id">🆔 ' + esc(p.pid) + '</span>' +
            (age[0] ? '<span class="pv-chip c-age">' + esc(age[0]) + '</span>' : '') +
            (age[1] ? '<span class="pv-chip c-sex">' + esc(age[1]) + '</span>' : '') +
            '<span class="pv-chip c-cnt">' + p.reports.length + ' report' + (p.reports.length === 1 ? '' : 's') + '</span>' +
            (nLis ? '<span class="pv-src s-lis">LIS ' + nLis + '</span>' : '') +
            (nMan ? '<span class="pv-src s-man">Non-LIS ' + nMan + '</span>' : '') +
            '</div></div>' +
            '</div>' +
            (patientDx ? '<div class="pv-boxes pv-pdx">' + box('dx', 'Primary Diagnosis', patientDx) + '</div>' : '') +
            '</div>' +
            '<div class="pv-reps">' + tableHtml + '</div>' +
            '<div class="pv-foot"><span class="hint">' + (n ? n + ' of ' + p.reports.length + ' ticked' : 'Nothing ticked') + '</span>' +
            '<div class="pv-foot-btns">' +
            '<button type="button" class="pv-untick" data-act="toggle-all-pt"' + (hasAnySelectable ? '' : ' disabled') + '>' + (n ? '☐ Untick all' : '☑ Tick all') + '</button>' +
            '<button class="pv-thumb" data-act="approve" title="Approve all ticked reports for this patient" ' + (n ? '' : 'disabled') + '>👍 Approve all (' + n + ')</button>' +
            '</div></div>' +
            '<div class="pv-msg">' + esc(msgs[p.pid] || '') + '</div>';
    }

    function grid() { return document.querySelector('#mias-pv .pv-grid'); }
    function cardEl(pid) { return document.querySelector('#mias-pv .pv-blk[data-pid="' + cssq(pid) + '"]'); }

    // Draws a finished patient's card. An existing card is only redrawn when asked (after an
    // approval) or when nothing in it is being used, so it never jumps under your cursor.
    function renderCard(p, force) {
        const g = grid();
        if (!g) return;
        let el = cardEl(p.pid);
        if (el && !force && el.contains(document.activeElement)) { p._dirty = true; return; }
        p._dirty = false;
        const html = cardHtml(p);
        if (el && el.__html === html) return;
        if (!el) {
            el = document.createElement('div');
            el.className = 'pv-blk';
            el.setAttribute('data-pid', p.pid);
            g.appendChild(el);
        }
        el.innerHTML = html;
        el.__html = html;
        el.classList.remove('busy');
        ensureFocus();
        if (paramMode) renderParamView();
        const empty = document.querySelector('#mias-pv .pv-empty');
        if (empty) empty.remove();
    }
    // Patients with 1, 2, or 3 reports are combined into pages of up to singleGroupMax reports
    // (default 50, configurable via popup slider). Patients with 4+ reports are shown individually.
    let singleGroupMax = (typeof window.__miasSingleGroupSize === 'number')
        ? Math.max(1, Math.min(50, window.__miasSingleGroupSize | 0))
        : 50;
    try {
        if (typeof window.__miasSingleGroupSize !== 'number') {
            const sg = localStorage.getItem('miasSingleGroupSize');
            if (sg != null) singleGroupMax = Math.max(1, Math.min(50, parseInt(sg, 10) || 50));
        }
    } catch (e) { }
    let paramMode = false;
    let activeParam = null;
    let paramPageIdx = 0;
    function syncGroupSizeUI() {
        const root = document.getElementById('mias-pv');
        if (!root) return;
        const btn = root.querySelector('[data-act="toggle-grp-pop"]');
        if (btn) btn.textContent = '⚙️ ' + (singleGroupMax === 1 ? '1 (off)' : singleGroupMax);
        const val = root.querySelector('.pv-gpop-val');
        if (val) val.textContent = singleGroupMax === 1 ? '1 (off)' : String(singleGroupMax);
        const sl = root.querySelector('.pv-gslider');
        if (sl && sl.value !== String(singleGroupMax)) sl.value = String(singleGroupMax);
        root.querySelectorAll('.pv-gpresets button[data-g]').forEach(b => {
            b.classList.toggle('on', parseInt(b.getAttribute('data-g'), 10) === singleGroupMax);
        });
    }
    function setSingleGroupSize(n) {
        singleGroupMax = Math.max(1, Math.min(50, parseInt(n, 10) || 50));
        try { localStorage.setItem('miasSingleGroupSize', String(singleGroupMax)); } catch (e) { }
        try { if (miasExtAlive() && chrome.storage && chrome.storage.local) chrome.storage.local.set({ miasSingleGroupSize: singleGroupMax }); } catch (e) { }
        syncGroupSizeUI();
        syncModeUI();
    }
    const PV_FONT_MIN = 0.6, PV_FONT_MAX = 1.3, PV_FONT_STEP = 0.05;
    const clampFontScale = (v) => {
        const n = parseFloat(v);
        if (!isFinite(n)) return 1;
        return Math.round(Math.min(PV_FONT_MAX, Math.max(PV_FONT_MIN, n)) * 100) / 100;
    };
    let pvFontScale = 1;
    try { const s = localStorage.getItem('miasPvFontScale'); if (s != null) pvFontScale = clampFontScale(s); } catch (e) { }
    function applyFontScale(save) {
        pvFontScale = clampFontScale(pvFontScale);
        if (save) {
            try { localStorage.setItem('miasPvFontScale', String(pvFontScale)); } catch (e) { }
            try { if (miasExtAlive() && chrome.storage && chrome.storage.local) chrome.storage.local.set({ miasPvFontScale: pvFontScale }); } catch (e) { }
        }
        const root = document.getElementById('mias-pv');
        if (root) {
            root.style.setProperty('--pv-zoom', String(pvFontScale));
            root.__h = null;
            root.__bh = null;
            fitHeight();
        }
        const w = document.getElementById('mias-pv-font');
        if (w) {
            const pct = w.querySelector('.pv-fpct');
            const dec = w.querySelector('[data-f="dec"]');
            const inc = w.querySelector('[data-f="inc"]');
            if (pct) pct.textContent = Math.round(pvFontScale * 100) + '%';
            if (dec) dec.disabled = pvFontScale <= PV_FONT_MIN + 0.001;
            if (inc) inc.disabled = pvFontScale >= PV_FONT_MAX - 0.001;
        }
    }
    function syncFontWidget() {
        const root = document.getElementById('mias-pv');
        let w = document.getElementById('mias-pv-font');
        const shouldShow = !!root && root.isConnected && !showSite && !IS_FETCHER;
        if (!shouldShow) { if (w) w.remove(); return; }
        if (!w && document.body) {
            w = document.createElement('div');
            w.id = 'mias-pv-font';
            w.title = 'Adjust Lab Approvals font size (drag ⋮⋮ to move)';
            w.innerHTML = '<span class="pv-fgrip" title="Drag to move">⋮⋮</span>' +
                '<button type="button" data-f="dec" title="Decrease font size">A−</button>' +
                '<button type="button" class="pv-fpct" data-f="reset" title="Reset font size to 100%">100%</button>' +
                '<button type="button" data-f="inc" title="Increase font size">A+</button>';
            w.addEventListener('click', (e) => {
                const btn = e.target.closest('button[data-f]');
                if (!btn) return;
                btn.blur();
                const act = btn.getAttribute('data-f');
                if (act === 'dec') pvFontScale = clampFontScale(pvFontScale - PV_FONT_STEP);
                else if (act === 'inc') pvFontScale = clampFontScale(pvFontScale + PV_FONT_STEP);
                else if (act === 'reset') pvFontScale = 1;
                applyFontScale(true);
            });
            document.body.appendChild(w);
            const grip = w.querySelector('.pv-fgrip');
            _miasMakeDraggable(w, { handle: grip, storageKey: 'mias_pos_pv_font' });
        }
        applyFontScale(false);
    }
    try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.get(['miasSingleGroupSize', 'miasParamMode', 'miasPvFontScale'], (res) => {
                if (typeof window.__miasSingleGroupSize !== 'number' && res && res.miasSingleGroupSize != null) {
                    singleGroupMax = Math.max(1, Math.min(50, parseInt(res.miasSingleGroupSize, 10) || 50));
                }
                if (res && res.miasParamMode != null) paramMode = !!res.miasParamMode;
                if (res && res.miasPvFontScale != null) {
                    pvFontScale = clampFontScale(res.miasPvFontScale);
                    try { localStorage.setItem('miasPvFontScale', String(pvFontScale)); } catch (e) { }
                    applyFontScale(false);
                }
                syncGroupSizeUI();
                syncModeUI();
            });
            if (chrome.storage.onChanged) {
                chrome.storage.onChanged.addListener((ch, area) => {
                    if (area !== 'local') return;
                    if (ch.miasSingleGroupSize) {
                        singleGroupMax = Math.max(1, Math.min(50, parseInt(ch.miasSingleGroupSize.newValue, 10) || 50));
                        try { localStorage.setItem('miasSingleGroupSize', String(singleGroupMax)); } catch (e) { }
                        syncGroupSizeUI();
                    }
                    if (ch.miasParamMode) {
                        paramMode = !!ch.miasParamMode.newValue;
                    }
                    if (ch.miasPvFontScale) {
                        pvFontScale = clampFontScale(ch.miasPvFontScale.newValue);
                        try { localStorage.setItem('miasPvFontScale', String(pvFontScale)); } catch (e) { }
                        applyFontScale(false);
                    }
                    if (ch.miasSingleGroupSize || ch.miasParamMode) syncModeUI();
                });
            }
        }
    } catch (e) { }
    let focusPid = null;
    const readyOrder = () => doneOrder.filter(pid => { const p = patients.get(pid); return p && p.state === 'done'; });
    function readyPages() {
        const order = readyOrder();
        const pages = [];
        let grp = null, grpReps = 0;
        for (const pid of order) {
            const p = patients.get(pid);
            const rLen = p ? p.reports.filter(r => !approvingKeys.has(r.key)).length : 0;
            if (singleGroupMax > 1 && rLen >= 1 && rLen <= 3) {
                if (grp && grpReps + rLen > singleGroupMax) { grp = null; grpReps = 0; }
                if (!grp) { grp = [pid]; grpReps = rLen; pages.push(grp); }
                else { grp.push(pid); grpReps += rLen; }
                if (grpReps >= singleGroupMax) { grp = null; grpReps = 0; }
            } else {
                pages.push([pid]);
            }
        }
        return pages;
    }
    function activePage(pages) {
        const list = pages || readyPages();
        return list.find(pg => pg.includes(focusPid)) || list[0] || [];
    }
    function setFocus(pid) {
        if (pid !== focusPid) {
            focusPid = pid;
            const root = document.getElementById('mias-pv');
            if (root) root.scrollTop = 0;
        }
        applyFilter();
        renderNav();
    }
    function ensureFocus() {
        const order = readyOrder();
        if (!focusPid || !order.includes(focusPid)) setFocus(order[0] || null);
        else { applyFilter(); renderNav(); }
    }
    function step(dir) {
        const pages = readyPages();
        if (!pages.length) return setFocus(null);
        const i = pages.findIndex(pg => pg.includes(focusPid));
        const j = i < 0 ? 0 : (i + dir + pages.length) % pages.length;
        setFocus(pages[j][0]);
    }
    function pageReportCount(pg) {
        return pg.reduce((sum, pid) => {
            const p = patients.get(pid);
            return sum + (p ? p.reports.filter(r => !approvingKeys.has(r.key)).length : 0);
        }, 0);
    }
    function renderGroupBar(pages) {
        if (paramMode) return;
        const bar = document.querySelector('#mias-pv .pv-grp');
        if (!bar) return;
        const pg = !query ? activePage(pages) : [];
        if (pg.length < 2) { bar.classList.remove('on'); return; }
        const totalReps = pageReportCount(pg);
        const tickedReps = pg.reduce((sum, pid) => { const p = patients.get(pid); return sum + (p ? tickCount(p) : 0); }, 0);
        bar.classList.add('on');
        bar.querySelector('.lbl').innerHTML = '📋 ' + pg.length + ' patients (' + totalReps + ' reports) grouped<span class="sub">(max ' + singleGroupMax + ' reports)</span>';
        const untickBtn = bar.querySelector('[data-act=toggle-all-grp]');
        if (untickBtn) { untickBtn.textContent = tickedReps ? '☐ Untick all' : '☑ Tick all'; untickBtn.disabled = !totalReps; }
        const btn = bar.querySelector('[data-act=approve-group]');
        btn.textContent = '👍 Approve all (' + tickedReps + ')';
        btn.disabled = !tickedReps;
    }
    function renderNav() {
        if (paramMode) return;
        const nav = document.querySelector('#mias-pv .pv-nav');
        if (!nav) return;
        const pages = readyPages();
        const i = pages.findIndex(pg => pg.includes(focusPid));
        const pg = i >= 0 ? pages[i] : [];
        const totalReps = pageReportCount(pg);
        nav.style.display = query ? 'none' : '';
        nav.querySelector('.pos').textContent = pages.length
            ? (pg.length > 1 ? 'Group ' + (i + 1) + ' of ' + pages.length + ' (' + pg.length + ' pts · ' + totalReps + ' reps)' : 'Patient ' + (i + 1) + ' of ' + pages.length + ' ready')
            : 'No patient ready yet';
        nav.querySelectorAll('button').forEach(b => { b.disabled = pages.length < 2; });
        const wait = document.querySelector('#mias-pv .pv-wait1');
        if (wait) wait.style.display = !query && !pages.length && patients.size ? '' : 'none';
        renderGroupBar(pages);
    }

    // ---------- parameter-based checking view ----------
    function paramGroups() {
        const map = new Map();
        for (const pid of readyOrder()) {
            const p = patients.get(pid);
            if (!p) continue;
            for (const r of p.reports) {
                if (approvingKeys.has(r.key) || rejecting.has(r.key)) continue;
                const res = results[r.key];
                if (!res || !res.findings || !res.findings.length) continue;
                if (query && !matches(p) && !qNorm(r.title).includes(query)) continue;
                const label = (r.title || 'Other').trim();
                const norm = label.toLowerCase();
                let g = map.get(norm);
                if (!g) {
                    const gi = testGroupInfo(label, res.findings);
                    g = { norm, name: label, group: gi.name, order: gi.order, sub: gi.sub, items: [] };
                    map.set(norm, g);
                }
                g.items.push({ pid, p, r });
            }
        }
        return Array.from(map.values()).sort((a, b) => a.order - b.order || a.sub - b.sub || b.items.length - a.items.length || a.name.localeCompare(b.name));
    }
    function activeParamSlice(groups) {
        const list = groups || paramGroups();
        if (!list.length) return { groups: list, grp: null, pages: [], pageIdx: 0, items: [] };
        let grp = list.find(g => g.norm === activeParam) || list[0];
        activeParam = grp.norm;
        const size = Math.max(1, singleGroupMax);
        const pages = [];
        for (let i = 0; i < grp.items.length; i += size) pages.push(grp.items.slice(i, i + size));
        if (paramPageIdx >= pages.length) paramPageIdx = Math.max(0, pages.length - 1);
        return { groups: list, grp, pages, pageIdx: paramPageIdx, items: pages[paramPageIdx] || [] };
    }
    function paramItemCardHtml(item) {
        const { p, r } = item;
        const info = p.info || {};
        const res = results[r.key];
        const c = (res && res.case) || {};
        const dx = c.diagnosis || (res && res.dx) || info.diagnosis || info.dx || '';
        const sum = c.summary && !/imported\s+from\s+lis/i.test(c.summary) ? box('sum', 'Summary', c.summary) : '';
        const age = info.age ? String(info.age).split('·').map(x => x.trim()) : [];
        const initials = String(p.name || '?').replace(/[^A-Za-z ]/g, ' ').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '?';
        const tickedNow = isTicked(r.key);
        const spanAttr = res.findings.length > 1 ? ' rowspan="' + res.findings.length + '"' : '';
        const rowsHtml = res.findings.map((f, fIdx) => {
            const w = wanted(r.key, f);
            const opts = (f.options.length ? f.options : ['Normal', 'Low', 'High', 'Critically Low', 'Critically High'])
                .map(o => '<option' + (o === w ? ' selected' : '') + '>' + esc(o) + '</option>').join('');
            const vt = stTone(w || f.mias);
            const vcls = vt ? ' v-' + vt : '';
            const note = f.mias && f.status && f.status !== f.mias ? '<div class="fix">site had ' + esc(f.status) + '</div>' : '';
            const mcls = !f.mias ? '' : (/Critic/.test(f.mias) ? 'g-crit' : (f.mias === 'Normal' ? 'g-Normal' : 'g-High'));
            const chkCell = fIdx === 0
                ? '<td class="pv-chk-col"' + spanAttr + '><input type="checkbox" class="pv-rep-chk" data-key="' + esc(r.key) + '" title="Tick / Untick ' + esc(r.title) + '"' + (tickedNow ? ' checked' : '') + '></td>'
                : '';
            const repMeta = fIdx === 0 ? metaBadges(res) : '';
            return '<tr class="' + (tickedNow ? '' : 'pv-unticked') + '" data-key="' + esc(r.key) + '">' + chkCell + '<td class="fn">' + esc(f.name) + repMeta + '</td><td class="valc"><span class="val' + vcls + '">' + esc(f.value) + '</span></td><td class="ref">' + esc(f.ref) + '</td>' +
                '<td>' + (f.mias ? '<span class="g ' + mcls + '">' + esc(f.mias) + '</span>' : '<span class="muted">—</span>') + '</td>' +
                '<td><select data-key="' + esc(r.key) + '" data-f="' + esc(f.name) + '" data-orig="' + esc(f.status) + '" class="' + (w !== f.status ? 'chg' : '') + '">' + opts + '</select>' + note + '</td></tr>';
        }).join('');
        const rg = keyGrade(r.key);
        const tone = stTone(rg) || 'none';
        return '<div class="pv-blk in-grp pv-param-card" data-pid="' + esc(p.pid) + '" data-key="' + esc(r.key) + '">' +
            '<div class="pv-top"><div class="pv-head"><div class="pv-av" aria-hidden="true">' + esc(initials) + '</div>' +
            '<div class="nm"><a class="pv-name" href="#" data-act="profile" title="Open this patient\'s profile">' + esc(p.name || 'Patient') + ' <span class="ext">↗</span></a>' +
            '<div class="pv-meta" style="padding:6px 0 0">' +
            '<span class="pv-chip c-id">🆔 ' + esc(p.pid) + '</span>' +
            (age[0] ? '<span class="pv-chip c-age">' + esc(age[0]) + '</span>' : '') +
            (age[1] ? '<span class="pv-chip c-sex">' + esc(age[1]) + '</span>' : '') +
            '</div></div></div>' +
            (dx ? '<div class="pv-boxes pv-pdx">' + box('dx', 'Primary Diagnosis', dx) + '</div>' : '') +
            '</div>' +
            '<div class="pv-reps"><div class="pv-rep tone-' + tone + '">' +
            (sum ? '<div class="pv-boxes">' + sum + '</div>' : '') +
            '<table class="pv-tbl"><thead><tr><th class="pv-chk-col"></th><th>Finding</th><th>Value</th><th>Reference</th><th>MIAS</th><th>Status</th></tr></thead><tbody>' + rowsHtml + '</tbody></table>' +
            '</div></div></div>';
    }
    function renderParamView() {
        const root = document.getElementById('mias-pv');
        if (!root) return;
        const pbar = root.querySelector('.pv-pbar');
        const pgrid = root.querySelector('.pv-pgrid');
        const g = grid();
        if (!paramMode) {
            if (pbar) pbar.classList.remove('on');
            if (pgrid) { pgrid.classList.remove('on'); pgrid.innerHTML = ''; }
            if (g) g.style.display = '';
            return;
        }
        if (g) g.style.display = 'none';
        const s = activeParamSlice();
        if (pbar) {
            pbar.classList.toggle('on', s.groups.length > 0);
            let lastPGrp = '';
            pbar.innerHTML = s.groups.map(gr => {
                let hdr = '';
                if (gr.group !== lastPGrp) {
                    lastPGrp = gr.group;
                    hdr = '<span class="pv-pgrp-lbl">' + esc(gr.group) + '</span>';
                }
                return hdr + '<button type="button" class="pv-pchip' + (gr.norm === activeParam ? ' on' : '') + '" data-act="pick-param" data-param="' + esc(gr.norm) + '" title="' + esc(gr.group) + '">' +
                    esc(gr.name) + ' <span class="n">(' + gr.items.length + ')</span></button>';
            }).join('');
        }
        if (pgrid) {
            pgrid.classList.add('on');
            pgrid.innerHTML = s.items.map(paramItemCardHtml).join('');
        }
        const nav = root.querySelector('.pv-nav');
        if (nav) {
            const totalPages = s.groups.reduce((acc, gr) => acc + Math.ceil(gr.items.length / Math.max(1, singleGroupMax)), 0);
            nav.style.display = '';
            nav.querySelector('.pos').textContent = s.grp
                ? s.grp.name + (s.pages.length > 1 ? ' (' + (s.pageIdx + 1) + '/' + s.pages.length + ')' : '') + ' · ' + s.items.length + ' rep' + (s.items.length === 1 ? '' : 's')
                : 'No parameter ready yet';
            nav.querySelectorAll('button').forEach(b => { b.disabled = totalPages < 2; });
        }
        const wait = root.querySelector('.pv-wait1');
        if (wait) wait.style.display = !s.grp && patients.size ? '' : 'none';
        const none = root.querySelector('.pv-none');
        if (none) {
            none.style.display = query && !s.grp ? '' : 'none';
            if (query && !s.grp) none.textContent = 'No fetched report matches "' + query + '".';
        }
        const bar = root.querySelector('.pv-grp');
        if (bar) {
            const tickedItems = s.items.filter(it => isTicked(it.r.key));
            if (!s.grp) { bar.classList.remove('on'); }
            else {
                bar.classList.add('on');
                bar.querySelector('.lbl').innerHTML = '🧪 ' + esc(s.grp.name) + ' · ' + s.items.length + ' report' + (s.items.length === 1 ? '' : 's') + '<span class="sub">(max ' + singleGroupMax + ' per page)</span>';
                const untickBtn = bar.querySelector('[data-act=toggle-all-grp]');
                if (untickBtn) { untickBtn.textContent = tickedItems.length ? '☐ Untick all' : '☑ Tick all'; untickBtn.disabled = !s.items.length; }
                const btn = bar.querySelector('[data-act=approve-group]');
                btn.textContent = '👍 Approve all (' + tickedItems.length + ')';
                btn.disabled = !tickedItems.length;
            }
        }
    }
    function stepParam(dir) {
        const s = activeParamSlice();
        if (!s.groups.length) return;
        const flat = [];
        s.groups.forEach(gr => {
            const count = Math.ceil(gr.items.length / Math.max(1, singleGroupMax));
            for (let p = 0; p < count; p++) flat.push({ norm: gr.norm, pageIdx: p });
        });
        const cur = flat.findIndex(x => x.norm === activeParam && x.pageIdx === s.pageIdx);
        const next = flat[(cur < 0 ? 0 : cur + dir + flat.length) % flat.length];
        activeParam = next.norm;
        paramPageIdx = next.pageIdx;
        const root = document.getElementById('mias-pv');
        if (root) root.scrollTop = 0;
        renderParamView();
    }
    function approveParamPage() {
        const s = activeParamSlice();
        const items = s.items.filter(it => isTicked(it.r.key));
        if (!items.length) return;
        const byPid = new Map();
        for (const { pid, p, r } of items) {
            let j = byPid.get(pid);
            if (!j) { j = { pid, p, keys: [], want: {}, values: {} }; byPid.set(pid, j); }
            j.keys.push(r.key);
            j.want[r.key] = {}; j.values[r.key] = {};
            results[r.key].findings.forEach(f => { j.want[r.key][f.name] = wanted(r.key, f); j.values[r.key][f.name] = f.value; });
        }
        const jobs = Array.from(byPid.values());
        const hasAb = items.some(it => { const g = keyGrade(it.r.key); return g && g !== 'Normal'; });
        const run = () => {
            jobs.forEach(j => {
                j.keys.forEach(k => approvingKeys.add(k));
                if (j.p.reports.every(r => approvingKeys.has(r.key))) j.p.state = 'approving';
                approveQueue.push({ pid: j.pid, keys: j.keys, want: j.want, values: j.values });
            });
            renderParamView();
            renderBar();
            runApprovals();
        };
        if (!hasAb) return run();
        pvConfirm({
            title: 'Approve ' + items.length + ' ' + (s.grp ? s.grp.name : 'parameter') + ' report' + (items.length === 1 ? '' : 's') + '?',
            warn: 'Warning: Includes abnormal or critical report(s). Showing abnormal only — review carefully before approving.',
            bodyHtml: fmtConfirmJobs(jobs),
            onOk: run
        });
    }
    function syncModeUI() {
        const root = document.getElementById('mias-pv');
        if (root) {
            const title = root.querySelector('.pv-bar > b');
            if (title) title.textContent = paramMode ? '🧪 Lab reports by parameter' : '👥 Lab reports by patient';
            const btn = root.querySelector('[data-act="toggle-mode"]');
            if (btn) {
                btn.classList.toggle('on', paramMode);
                btn.textContent = paramMode ? '👥 By patient' : '🧪 By parameter';
            }
        }
        if (paramMode) renderParamView();
        else { renderParamView(); ensureFocus(); }
        renderBar();
    }

    function applyFilter() {
        if (paramMode) return;
        const g = grid();
        if (!g) return;
        const vis = query ? null : new Set(activePage());
        let shown = 0;
        Array.from(g.children).forEach(el => {
            const pid = el.getAttribute('data-pid');
            const p = patients.get(pid);
            const on = query ? (!p || matches(p)) : vis.has(pid);
            el.style.display = on ? '' : 'none';
            el.classList.toggle('in-grp', !query && vis.size > 1 && vis.has(pid));
            if (on) shown++;
        });
        const none = document.querySelector('#mias-pv .pv-none');
        if (none) {
            const fetching = query && Array.from(patients.values()).some(p => p.state !== 'done' && matches(p));
            none.style.display = query && !shown ? '' : 'none';
            none.textContent = fetching ? 'Fetching "' + query + '"…' : 'No fetched patient matches "' + query + '". Type the full patient ID to fetch it.';
        }
    }

    function removeCard(pid) { const el = cardEl(pid); if (el) el.remove(); }
    function setCardMsg(pid, text) { msgs[pid] = text; const el = cardEl(pid); const m = el && el.querySelector('.pv-msg'); if (m) m.textContent = text; }
    function setCardBusy(pid, on) { const el = cardEl(pid); if (el) el.classList.toggle('busy', on); }
    function updateApproveCount(pid) {
        const p = patients.get(pid), el = cardEl(pid);
        if (p && el) {
            el.__html = null;
            const n = tickCount(p);
            const selectable = p.reports.filter(r => results[r.key] && results[r.key].findings && results[r.key].findings.length && !rejecting.has(r.key) && !approvingKeys.has(r.key)).length;
            const b = el.querySelector('[data-act=approve]');
            if (b) {
                b.textContent = '👍 Approve all (' + n + ')';
                b.disabled = !n || p.state === 'approving';
            }
            const ub = el.querySelector('[data-act=toggle-all-pt]');
            if (ub) { ub.textContent = n ? '☐ Untick all' : '☑ Tick all'; ub.disabled = !selectable; }
            const hdrChk = el.querySelector('[data-act=toggle-all-pt-chk]');
            if (hdrChk) { hdrChk.checked = selectable > 0 && n === selectable; hdrChk.indeterminate = n > 0 && n < selectable; }
            const hint = el.querySelector('.pv-foot .hint');
            if (hint) hint.textContent = n ? n + ' of ' + p.reports.length + ' ticked' : 'Nothing ticked';
        }
        if (paramMode) {
            const bar = document.querySelector('#mias-pv .pv-grp');
            if (bar) {
                const s = activeParamSlice();
                const tickedItems = s.items.filter(it => isTicked(it.r.key));
                const ub = bar.querySelector('[data-act=toggle-all-grp]');
                if (ub) { ub.textContent = tickedItems.length ? '☐ Untick all' : '☑ Tick all'; ub.disabled = !s.items.length; }
                const btn = bar.querySelector('[data-act=approve-group]');
                if (btn) { btn.textContent = '👍 Approve all (' + tickedItems.length + ')'; btn.disabled = !tickedItems.length; }
            }
        } else {
            renderGroupBar();
        }
    }
    function setPatientAllTicked(pid, wantTick) {
        const p = patients.get(pid);
        if (!p) return;
        p.reports.forEach(r => {
            const res = results[r.key];
            if (!res || !res.findings || !res.findings.length || rejecting.has(r.key) || approvingKeys.has(r.key)) return;
            if (wantTick) { unticked.delete(r.key); ticked.add(r.key); }
            else { unticked.add(r.key); ticked.delete(r.key); }
        });
        const el = cardEl(pid);
        if (el) {
            el.querySelectorAll('input.pv-rep-chk[data-key]').forEach(c => { c.checked = wantTick; });
            el.querySelectorAll('tbody tr[data-key]').forEach(tr => { tr.classList.toggle('pv-unticked', !wantTick); });
        }
        updateApproveCount(pid);
    }
    function toggleGroupAllTicked() {
        if (paramMode) {
            const s = activeParamSlice();
            const anyTicked = s.items.some(it => isTicked(it.r.key));
            const wantTick = !anyTicked;
            s.items.forEach(it => {
                if (wantTick) { unticked.delete(it.r.key); ticked.add(it.r.key); }
                else { unticked.add(it.r.key); ticked.delete(it.r.key); }
            });
            renderParamView();
            return;
        }
        const pg = !query ? activePage() : [];
        if (!pg.length) return;
        const anyTicked = pg.some(pid => { const p = patients.get(pid); return p && tickCount(p) > 0; });
        const wantTick = !anyTicked;
        pg.forEach(pid => setPatientAllTicked(pid, wantTick));
    }

    let lastBar = '';
    function renderBar() {
        const st = document.querySelector('#mias-pv .pv-bar .st');
        if (!st) return;
        const list = Array.from(patients.values());
        const ready = list.filter(p => p.state === 'done').length;
        const readyToApprove = readyCount();
        const fs = useFetcher && fetchStatus.ok ? fetchStatus : null;
        const waiting = fs ? fs.queued + (fs.current ? 1 : 0) : list.filter(p => p.state === 'queued').length + (current ? 1 : 0);
        const total = fs && fs.total ? Math.max(0, fs.total - approvedCount) : siteTotal();
        const cur = fs ? fs.current : (current && patients.get(current));
        const loaded = fs ? fs.loaded : list.length;
        let html = '<b class="cnt">' + readyToApprove + '</b> ready to approve · ' + loaded + ' patient' + (loaded === 1 ? '' : 's') + ' found' +
            (total ? ' · ' + total + ' pending report' + (total === 1 ? '' : 's') : '') +
            (approvedCount ? ' · <span class="ok">✔ ' + approvedCount + ' approved</span>' : '');
        if (approving) {
            const ap = patients.get(approving) || {};
            html += ' · <span class="now">approving ' + esc(ap.name || approving) + ' in the background' + (ap.progress ? ' (' + esc(ap.progress) + ')' : '') +
                (approveQueue.length ? ', ' + approveQueue.length + ' more queued' : '') + '…</span>';
        }
        if (cur) html += ' · <span class="now">fetching ' + esc(cur.name || cur.pid) + (cur.progress ? ' (' + esc(cur.progress) + ')' : '') + '</span>' + (waiting > 1 ? ', ' + (waiting - 1) + ' more waiting' : '');
        else if (!list.length && !approving) html += ' · looking for pending reports…';
        const atLimit = readyToApprove >= READY_AHEAD + extraAhead && (waiting || (fs ? total > loaded : siteTotal() > siteRowButtons().length));
        if (atLimit && !cur && !approving) html += ' · <span class="now">paused at ' + (READY_AHEAD + extraAhead) + ' ready: approve some, or press Fetch more</span>';
        if (html !== lastBar) { st.innerHTML = html; st.title = st.textContent; lastBar = html; }
        renderNav();
        const more = document.querySelector('#mias-pv [data-act=more]');
        if (more) more.style.display = atLimit ? '' : 'none';
        if (!list.length && !document.querySelector('#mias-pv .pv-empty') && grid() && !grid().children.length) {
            grid().insertAdjacentHTML('beforebegin', '<div class="pv-empty">Fetching the first patient…</div>');
        }
    }

    function setSiteVisible(v) {
        if (v) unslim(true);
        showSite = v;
        window.__miasPvActive = !v;
        const card = siteCard();
        const root = document.getElementById('mias-pv');
        if (card) card.classList.toggle('mias-site-hidden', !v);
        if (root) root.style.display = v ? 'none' : '';
        let back = document.getElementById('mias-pv-back');
        if (v && !back) {
            back = document.createElement('button');
            back.id = 'mias-pv-back';
            back.textContent = '👥 Patient view';
            back.title = 'Return to Patient view (drag to move)';
            back.style.cssText = 'position:fixed;right:16px;bottom:90px;z-index:10010;border:0;border-radius:22px;padding:9px 15px;font:600 13px system-ui,sans-serif;color:#fff;background:linear-gradient(135deg,#4f46e5,#7c3aed);box-shadow:0 6px 18px rgba(79,70,229,.35);cursor:pointer';
            back.onclick = () => setSiteVisible(false);
            document.body.appendChild(back);
            _miasMakeDraggable(back, { storageKey: 'mias_pos_pv_back' });
        } else if (!v && back) back.remove();
        syncFontWidget();
    }

    // The site's page is a fixed-height, non-scrolling layout, so the panel scrolls itself.
    function fitHeight() {
        const root = document.getElementById('mias-pv');
        if (!root || root.style.display === 'none') return;
        const z = pvFontScale || 1;
        const top = Math.max(0, root.getBoundingClientRect().top);
        const par = root.parentElement;
        const parH = par && par.clientHeight ? Math.floor(par.getBoundingClientRect().bottom - top) : window.innerHeight - top;
        const dlg = root.closest('.motion-dialog, [role="dialog"]');
        const dlgH = dlg ? Math.floor(dlg.getBoundingClientRect().bottom - top - 6) : window.innerHeight - top;
        const h = Math.round(Math.max(200, Math.min(window.innerHeight - top, parH, dlgH) - 8) / z);
        if (root.__h !== h) { root.style.height = h + 'px'; root.__h = h; }
        const bar = root.querySelector('.pv-bar');
        const bh = bar ? bar.offsetHeight + 8 : 0;
        if (root.__bh !== bh) { root.style.setProperty('--pv-bar-h', bh + 'px'); root.__bh = bh; }
    }
    window.addEventListener('resize', fitHeight);
    function visiblePids() {
        const g = grid();
        if (!g) return [];
        return Array.from(g.children)
            .filter(el => el.style.display !== 'none')
            .map(el => el.getAttribute('data-pid'))
            .filter(Boolean);
    }
    let _pvSpaceHandled = false;
    function handlePvKey(code, key, target, evt) {
        const isSpace = code === 'Space' || key === ' ';
        if (pvDlg) {
            if (key === 'Escape') {
                if (evt) { evt.preventDefault(); evt.stopImmediatePropagation(); }
                pvDlg.cancel();
                return true;
            }
            if (target && target.matches && target.matches('#mias-pv-dlg textarea')) {
                // Typing a note: Space/Enter type normally; Ctrl+Enter confirms.
                if (key === 'Enter' && evt && (evt.ctrlKey || evt.metaKey)) {
                    evt.preventDefault(); evt.stopImmediatePropagation();
                    pvDlg.accept();
                    return true;
                }
                return false;
            }
            if (isSpace || key === 'Enter') {
                if (evt) { evt.preventDefault(); evt.stopImmediatePropagation(); if (evt.repeat) return true; }
                _pvSpaceHandled = isSpace;
                pvDlg.accept();
                return true;
            }
            return false;
        }
        if (!isSpace) return false;
        const root = document.getElementById('mias-pv');
        if (!root || root.style.display === 'none' || showSite) return false;
        // Only let Space type normally inside visible text inputs of our own UI (never hidden site inputs or selects).
        if (target && target.closest && target.closest('#mias-pv input:not([type=checkbox]), #mias-pv textarea, #mias-pv [contenteditable="true"], #mias-pv-dlg input, #mias-pv-dlg textarea')) return false;
        const pg = paramMode ? null : (query ? visiblePids() : activePage());
        if (!paramMode && !pg.length) return false;
        if (paramMode && !activeParamSlice().items.length) return false;
        if (evt) { evt.preventDefault(); evt.stopImmediatePropagation(); if (evt.repeat) return true; }
        _pvSpaceHandled = true;
        if (document.activeElement && document.activeElement !== document.body && document.activeElement.blur) {
            try { document.activeElement.blur(); } catch (_) { }
        }
        if (paramMode) approveParamPage();
        else if (pg.length > 1) approveGroup(pg);
        else approvePatient(pg[0]);
        return true;
    }
    window.addEventListener('keydown', (e) => {
        if (IS_FETCHER) {
            if (e.code === 'Space' || e.key === ' ' || e.key === 'Escape' || e.key === 'Enter') {
                e.preventDefault();
                e.stopImmediatePropagation();
                if (!e.repeat) {
                    try { window.parent.postMessage({ type: 'mias-pv-key', code: e.code, key: e.key }, location.origin); } catch (_) { }
                }
            }
            return;
        }
        handlePvKey(e.code, e.key, e.target, e);
    }, true);
    window.addEventListener('keyup', (e) => {
        if (_pvSpaceHandled && (e.code === 'Space' || e.key === ' ')) {
            _pvSpaceHandled = false;
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }, true);

    function resetPvSession() {
        if (fetcherFrame) { try { fetcherFrame.remove(); } catch (_) { } fetcherFrame = null; }
        fetchStatus = { ok: false, current: null, queued: 0, loaded: 0, total: 0 };
        patients.clear();
        doneOrder.length = 0;
        Object.keys(results).forEach(k => delete results[k]);
        Object.keys(chosen).forEach(k => delete chosen[k]);
        Object.keys(msgs).forEach(k => delete msgs[k]);
        approveQueue.length = 0;
        approvingKeys.clear();
        rejecting.clear();
        approving = null;
        current = null;
        focusPid = null;
        knownTotal = 0;
        slimQ = '';
        approvedCount = 0;
        extraAhead = 0;
        query = '';
        lastBar = '';
        showSite = false;
        _cachedApproveBtn = null;
    }

    function mount() {
        if (IS_FETCHER) return;
        if (!onPage()) {
            const oldFont = document.getElementById('mias-pv-font');
            if (oldFont) oldFont.remove();
            const oldBack = document.getElementById('mias-pv-back');
            if (oldBack) oldBack.remove();
            window.__miasPvActive = false;
            if (!isApprovalsUrl() && (fetcherFrame || patients.size || document.getElementById('mias-pv'))) {
                const old = document.getElementById('mias-pv');
                if (old) old.remove();
                resetPvSession();
            }
            return;
        }
        if (!miasExtAlive()) {               // extension reloaded: this old copy stops
            miasWarnStale();
            const old = document.getElementById('mias-pv');
            if (old) old.remove();
            const oldFont = document.getElementById('mias-pv-font');
            if (oldFont) oldFont.remove();
            const oldBack = document.getElementById('mias-pv-back');
            if (oldBack) oldBack.remove();
            const card = siteCard();
            if (card) card.classList.remove('mias-site-hidden');
            return;
        }
        const scope = findApprovalsScope();
        let root = document.getElementById('mias-pv');
        if (scope && !onPendingTab(scope)) {
            unslim();
            if (root) root.style.display = 'none';
            const c = (root && root.nextElementSibling) || siteCard();
            if (c) c.classList.remove('mias-site-hidden');
            window.__miasPvActive = false;
            const f = document.getElementById('mias-pv-font');
            if (f) f.remove();
            const bk = document.getElementById('mias-pv-back');
            if (bk) bk.remove();
            return;
        }
        slimIdle();
        let card = root && root.isConnected ? root.nextElementSibling : null;
        const abNow = approveButton();
        if (!card || !card.isConnected || (abNow && !card.contains(abNow))) card = siteCard();
        if (!card) return;
        css();
        if (!root || !root.isConnected) {
            root = document.createElement('div');
            root.id = 'mias-pv';
            root.innerHTML = '<div class="pv-bar"><b>' + (paramMode ? '🧪 Lab reports by parameter' : '👥 Lab reports by patient') + '</b>' +
                '<input class="pv-q" type="search" placeholder="Search patient, ID, or parameter…" aria-label="Search patient or parameter">' +
                '<button class="pv-b pv-mode' + (paramMode ? ' on' : '') + '" data-act="toggle-mode" title="Switch between patient-based and parameter-based checking">' + (paramMode ? '👥 By patient' : '🧪 By parameter') + '</button>' +
                '<span class="st"></span>' +
                '<span class="pv-nav"><button class="pv-b" data-act="prev" title="Previous">‹</button>' +
                '<span class="pos"></span><button class="pv-b" data-act="next" title="Next">›</button></span>' +
                '<button class="pv-b" data-act="more" style="display:none">Fetch more</button>' +
                '<div class="pv-gwrap">' +
                '<button type="button" class="pv-b pv-gbtn" data-act="toggle-grp-pop" title="Combine reports (1–3 results) per page">⚙️ ' + (singleGroupMax === 1 ? '1 (off)' : singleGroupMax) + '</button>' +
                '<div class="pv-gpop">' +
                '<div class="pv-gpop-hd"><span>Combine reports (1–3 results)</span><span class="pv-gpop-val">' + (singleGroupMax === 1 ? '1 (off)' : singleGroupMax) + '</span></div>' +
                '<input type="range" class="pv-gslider" min="1" max="50" value="' + singleGroupMax + '" aria-label="Combine reports per page">' +
                '<div class="pv-gpresets">' +
                '<button type="button" data-g="1">1 (off)</button><button type="button" data-g="10">10</button><button type="button" data-g="25">25</button><button type="button" data-g="50">50</button>' +
                '</div></div></div>' +
                '<button class="pv-b" data-act="site">Show original page</button></div>' +
                '<div class="pv-pbar"></div>' +
                '<div class="pv-none" style="display:none"></div>' +
                '<div class="pv-empty pv-wait1" style="display:none">Fetching the next patient…</div><div class="pv-grid"></div><div class="pv-pgrid"></div>' +
                '<div class="pv-grp"><span class="lbl"></span><div class="pv-grp-btns"><button type="button" class="pv-untick" data-act="toggle-all-grp">☐ Untick all</button><button class="pv-thumb" data-act="approve-group"></button></div></div>';
            root.querySelector('.pv-q').addEventListener('input', (e) => {
                query = qNorm(e.target.value);
                // A full ID that is not in the view yet goes to the front of the queue.
                if (/^\d{10,}$/.test(query) && !patients.has(query)) patients.set(query, { pid: query, name: '', state: 'queued', reports: [], info: {} });
                if (paramMode) renderParamView();
                else { applyFilter(); renderNav(); }
                renderBar();
            });
            const gSlider = root.querySelector('.pv-gslider');
            if (gSlider) {
                gSlider.addEventListener('input', (e) => setSingleGroupSize(e.target.value));
            }
            root.addEventListener('click', (e) => {
                const preset = e.target.closest('.pv-gpresets button[data-g]');
                if (preset) {
                    preset.blur();
                    return setSingleGroupSize(preset.getAttribute('data-g'));
                }
                const b = e.target.closest('button[data-act]');
                if (!b) {
                    if (!e.target.closest('.pv-gwrap')) {
                        const gp = root.querySelector('.pv-gpop');
                        const gb = root.querySelector('.pv-gbtn');
                        if (gp) gp.classList.remove('on');
                        if (gb) gb.classList.remove('on');
                    }
                    return;
                }
                b.blur();
                const act = b.getAttribute('data-act');
                if (act === 'toggle-grp-pop') {
                    const gp = root.querySelector('.pv-gpop');
                    const on = gp ? !gp.classList.contains('on') : false;
                    if (gp) gp.classList.toggle('on', on);
                    b.classList.toggle('on', on);
                    return;
                }
                if (act === 'site') return setSiteVisible(true);
                if (act === 'more') { extraAhead += READY_AHEAD; renderBar(); return; }
                if (act === 'toggle-mode') {
                    paramMode = !paramMode;
                    try { if (miasExtAlive()) chrome.storage.local.set({ miasParamMode: paramMode }); } catch (_) { }
                    return syncModeUI();
                }
                if (act === 'pick-param') {
                    activeParam = b.getAttribute('data-param');
                    paramPageIdx = 0;
                    const r = document.getElementById('mias-pv'); if (r) r.scrollTop = 0;
                    return renderParamView();
                }
                if (act === 'prev') return paramMode ? stepParam(-1) : step(-1);
                if (act === 'next') return paramMode ? stepParam(1) : step(1);
                if (act === 'approve-group') return paramMode ? approveParamPage() : approveGroup();
                if (act === 'toggle-all-grp') return toggleGroupAllTicked();
                const blk = b.closest('.pv-blk');
                if (act === 'toggle-all-pt' && blk) {
                    const pid = blk.getAttribute('data-pid');
                    const p = patients.get(pid);
                    if (p) setPatientAllTicked(pid, tickCount(p) === 0);
                    return;
                }
                if (act === 'approve' && blk) approvePatient(blk.getAttribute('data-pid'));
                if (act === 'reject' && blk) rejectReport(blk.getAttribute('data-pid'), b.getAttribute('data-key'));
            });
            root.addEventListener('click', (e) => {
                const a = e.target.closest('a[data-act=profile]');
                if (!a) return;
                e.preventDefault();
                const blk = a.closest('.pv-blk');
                if (blk) { const id = blk.getAttribute('data-pid'); if (window.__miasOpenPatient) window.__miasOpenPatient(id); else window.open(location.origin + '/?mias_open_patient=' + encodeURIComponent(id), '_blank'); }
            });
            // Changes inside a card update the state and that card's button only: no redraw.
            root.addEventListener('change', (e) => {
                const t = e.target;
                if (t.matches('input[type=checkbox][data-act="toggle-all-pt-chk"]')) {
                    const blk = t.closest('.pv-blk');
                    if (blk) setPatientAllTicked(blk.getAttribute('data-pid'), t.checked);
                    t.blur();
                    return;
                }
                const key = t.getAttribute('data-key');
                if (!key) return;
                const blk = t.closest('.pv-blk');
                if (t.matches('input[type=checkbox]')) {
                    if (t.checked) { unticked.delete(key); ticked.add(key); } else { unticked.add(key); ticked.delete(key); }
                    if (blk) {
                        blk.querySelectorAll('tbody tr[data-key="' + cssq(key) + '"]').forEach(tr => tr.classList.toggle('pv-unticked', !t.checked));
                    }
                    t.blur();
                } else if (t.matches('select')) {
                    (chosen[key] = chosen[key] || {})[t.getAttribute('data-f')] = t.value;
                    t.classList.toggle('chg', t.value !== t.getAttribute('data-orig'));
                    recolorReport(t);
                    t.blur();
                }
                if (blk) {
                    const el = blk; el.__html = null; // card state changed; next forced draw rebuilds it
                    updateApproveCount(blk.getAttribute('data-pid'));
                }
            });
            card.parentElement.insertBefore(root, card);
            // Re-show cards finished before a remount (the site can rebuild its page).
            doneOrder.forEach(pid => { const p = patients.get(pid); if (p) renderCard(p, true); });
            if (!useFetcher) discover();
            syncGroupSizeUI();
            syncModeUI();
        }
        root.style.display = showSite ? 'none' : '';
        if (!showSite) card.classList.add('mias-site-hidden');
        window.__miasPvActive = !showSite;
        syncFontWidget();
        fitHeight();
        requestAnimationFrame(fitHeight);
        setTimeout(fitHeight, 120);
        // Cards whose redraw was skipped while in use.
        patients.forEach(p => { if (p._dirty && p.state === 'done') renderCard(p); });
        if (useFetcher) startFetcher(); else worker();
    }

    // ---------- background fetcher ----------
    // The page shown to you approves; a hidden copy of the approvals page (an iframe opened
    // with ?mias_fetcher=1) does all the searching and grading and sends each finished
    // patient here. If the copy does not report within 30 s, this page fetches by itself.
    let useFetcher = !IS_FETCHER;
    let fetcherFrame = null, fetcherStarted = 0, fetchStatus = { ok: false, current: null, queued: 0, loaded: 0, total: 0 };

    function toFetcher(msg) {
        try { if (fetcherFrame && fetcherFrame.contentWindow) fetcherFrame.contentWindow.postMessage(msg, location.origin); } catch (e) { }
    }
    function receivePatient(m) {
        const reports = (m.reports || []).filter(r => !isApprovedKey(r.key));
        Object.assign(results, m.results || {});
        let p = patients.get(m.pid);
        if (p && p.state === 'approving') return;
        if (!reports.length) {
            if (p) { patients.delete(m.pid); const i = doneOrder.indexOf(m.pid); if (i >= 0) doneOrder.splice(i, 1); removeCard(m.pid); ensureFocus(); if (paramMode) renderParamView(); }
            return;
        }
        if (!p) { p = { pid: m.pid }; patients.set(m.pid, p); }
        Object.assign(p, { name: m.name || p.name, info: m.info || {}, reports, state: 'done' });
        if (!doneOrder.includes(m.pid)) doneOrder.push(m.pid);
        renderCard(p);
        renderBar();
    }
    function startFetcher() {
        if (fetcherFrame || !useFetcher) return;
        fetcherFrame = document.createElement('iframe');
        fetcherFrame.id = 'mias-pv-fetcher';
        fetcherFrame.setAttribute('aria-hidden', 'true');
        fetcherFrame.tabIndex = -1;
        fetcherFrame.style.cssText = 'position:fixed;left:-13000px;top:0;width:1200px;height:900px;opacity:0;pointer-events:none;border:0';
        fetcherFrame.src = location.origin + '/approvals?type=lab-results&mias_fetcher=1';
        document.body.appendChild(fetcherFrame);
        fetcherStarted = Date.now();
        if (!startFetcher._msgBound) {
            startFetcher._msgBound = true;
            window.addEventListener('message', (e) => {
                if (e.origin !== location.origin || !fetcherFrame || e.source !== fetcherFrame.contentWindow) return;
                const m = e.data || {};
                if (m.type === 'mias-pv-status') {
                    const first = !fetchStatus.ok;
                    fetchStatus = Object.assign({ ok: true }, m);
                    if (first) toFetcher({ type: 'mias-pv-want', n: (showSite || !onPage() || !window.__miasPvActive) ? 0 : Math.max(0, READY_AHEAD + extraAhead - readyCount()), query });
                    renderBar();
                }
                else if (m.type === 'mias-pv-patient') receivePatient(m);
                else if (m.type === 'mias-pv-key') handlePvKey(m.code, m.key, null, null);
            });
        }
        // Tell the copy how many more patients to prepare, and what you are searching for.
        if (!startFetcher._timer) {
            startFetcher._timer = setInterval(() => {
                if (!useFetcher || !fetcherFrame) return;
                if (!fetchStatus.ok && Date.now() - fetcherStarted > 30000) {   // copy never reported
                    useFetcher = false;
                    fetcherFrame.remove(); fetcherFrame = null;
                    discover();
                    worker();
                    return;
                }
                const paused = showSite || !onPage() || !window.__miasPvActive;
                toFetcher({ type: 'mias-pv-want', n: paused ? 0 : Math.max(0, READY_AHEAD + extraAhead - readyCount()), query });
            }, 1000);
        }
    }

    async function fetcherMain() {
        let budget = 0, prio = '', noMoreUntil = 0;
        window.addEventListener('message', (e) => {
            if (e.source !== window.parent || e.origin !== location.origin) return;
            const m = e.data || {};
            if (m.type === 'mias-pv-want') {
                const nextBudget = m.n | 0;
                if (nextBudget > budget) noMoreUntil = 0;
                budget = nextBudget;
                prio = qNorm(m.query || '');
            }
        });
        const post = (m) => { try { window.parent.postMessage(m, location.origin); } catch (e) { } };
        const known = new Map(); // pid -> { pid, name, state, keys }
        const status = (cur) => post({
            type: 'mias-pv-status', current: cur,
            queued: Array.from(known.values()).filter(k => k.state === 'queued').length, loaded: known.size, total: siteTotal()
        });
        const disc = () => {
            let added = 0;
            for (const r of allRows()) {
                const k = known.get(r.pid);
                if (!k) { known.set(r.pid, { pid: r.pid, name: r.name, state: 'queued', keys: new Set() }); added++; }
                else if ((k.state === 'done' || k.state === 'missing') && !k.keys.has(r.key)) { k.state = 'queued'; added++; }
            }
            return added;
        };
        async function fetchOne(k) {
            k.state = 'checking';
            status({ name: k.name || k.pid, progress: '' });
            const preRows = allRows().filter(r => r.pid === k.pid);
            await searchFor(k.pid);
            let rows = allRows().filter(r => r.pid === k.pid);
            if (!rows.length && preRows.length) {
                await clearSearch(4000);
                rows = allRows().filter(r => r.pid === k.pid);
                if (!rows.length) rows = preRows;
            }
            if (!rows.length) {
                k.state = 'missing';
                post({ type: 'mias-pv-patient', pid: k.pid, reports: [], results: {} });
                return;
            }
            const res = {}, info = {};
            for (let i = 0; i < rows.length; i++) {
                status({ name: rows[0].name || k.pid, progress: (i + 1) + '/' + rows.length });
                const r = await analyse(rows[i].key, true);
                res[rows[i].key] = r;
                ['age', 'dx', 'dept'].forEach(x => { if (r[x] && !info[x]) info[x] = r[x]; });
                if (r.case) ['diagnosis', 'indication'].forEach(x => { if (r.case[x] && !info[x]) info[x] = r.case[x]; });
            }
            if (!k.keys) k.keys = new Set();
            rows.forEach(r => k.keys.add(r.key));
            k.state = 'done';
            k.name = rows[0].name || k.name;
            post({
                type: 'mias-pv-patient', pid: k.pid, name: k.name, info,
                reports: rows.map(r => ({ key: r.key, title: r.title, flag: r.flag })), results: res
            });
        }
        for (let i = 0; i < 240 && !siteRowButtons().length; i++) {  // wait for the list
            const sb = searchBox();
            if (sb && sb.value) setSearch('');   // a search the site restored could hide every report
            await sleep(150);
        }
        disc();
        status(null);
        let lastTotal = 0, lastPrio = '';
        while (miasExtAlive()) {
            const curTotal = siteTotal();
            if (curTotal !== lastTotal || prio !== lastPrio) {
                lastTotal = curTotal;
                lastPrio = prio;
                noMoreUntil = 0;
            }
            const queued = Array.from(known.values()).filter(k => k.state === 'queued');
            let next = prio && queued.find(k => qNorm(k.name).includes(prio) || k.pid.includes(prio));
            if (!next && /^\d{10,}$/.test(prio) && !known.has(prio)) {
                known.set(prio, { pid: prio, name: '', state: 'queued', keys: new Set() });
                continue;
            }
            if (!next && budget > 0) next = queued[0];
            if (next) { await fetchOne(next); if (budget > 0) budget--; status(null); continue; }
            const alreadyHave = prio && Array.from(known.values()).some(k => k.state === 'done' && (qNorm(k.name).includes(prio) || k.pid.includes(prio)));
            const wantMore = (!queued.length && budget > 0) || (prio && !next && !alreadyHave);
            if (wantMore && Date.now() >= noMoreUntil) {
                const res = await advanceListForMore(disc, 15);
                if (!res.added && !res.moved) noMoreUntil = Date.now() + 12000;
            }
            status(null);
            await sleep(250);
        }
    }

    if (IS_FETCHER) setTimeout(fetcherMain, 150);
    else {
        setInterval(mount, 800);
        const fastMount = _miasThrottle(mount, 120);
        document.addEventListener('click', (e) => {
            if (e.target && e.target.closest && e.target.closest('[role="tab"], .modal-close, button')) setTimeout(fastMount, 60);
        }, true);
        if (document.body) new MutationObserver(fastMount).observe(document.body, { childList: true });
        setTimeout(mount, 250);
    }
})();

// Floating button to open the Lab Result Approvals page from anywhere else on the site.
(function approvalsFloatingButton() {
    if (window.top !== window) return;
    const ensureFab = () => {
        const onApprovals = (location.pathname.startsWith('/approvals') && /type=lab-results/.test(location.search)) ||
            !!document.getElementById('mias-pv') ||
            Array.from(document.querySelectorAll('h1,h2')).some(x => /^\s*Lab Result Approvals\s*$/i.test(x.textContent || ''));
        let fab = document.getElementById('mias-open-approvals-fab');
        if (onApprovals) { if (fab) fab.remove(); return; }
        if (fab || !document.body) return;
        fab = document.createElement('a');
        fab.id = 'mias-open-approvals-fab';
        fab.href = '/approvals?type=lab-results';
        fab.textContent = '🧪 Approvals';
        fab.title = 'Open Lab Result Approvals page (drag to move)';
        fab.style.cssText = 'position:fixed;right:16px;bottom:20px;z-index:10010;border:0;border-radius:999px;padding:10px 16px;font:600 13px system-ui,-apple-system,sans-serif;color:#fff;text-decoration:none;background:linear-gradient(135deg,#2563eb,#4f46e5);box-shadow:0 6px 18px rgba(37,99,235,.35);cursor:pointer;transition:box-shadow .15s ease';
        fab.onmouseenter = () => { fab.style.boxShadow = '0 8px 22px rgba(37,99,235,.45)'; };
        fab.onmouseleave = () => { fab.style.boxShadow = '0 6px 18px rgba(37,99,235,.35)'; };
        document.body.appendChild(fab);
        _miasMakeDraggable(fab, { storageKey: 'mias_pos_fab' });
    };
    setInterval(ensureFab, 1500);
    setTimeout(ensureFab, 300);
})();


// ==================================================================================
// OPEN PATIENT PROFILE — a tab opened with ?mias_open_patient=<ID> (from the patient view)
// types the ID into the site's "Search patients..." box and clicks the matching result,
// which takes this tab to that patient's profile.
// ==================================================================================
(function openPatientProfile() {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    let busy = false;
    const go = (pid) => { if (busy || !pid) return; busy = true; run(String(pid).trim()).finally(() => { busy = false; }); };
    window.__miasOpenPatient = go; // used by the patient view's name link (same tab)
    const run = async (pid) => {
        try { showMiasToast('🔎 Opening patient ' + pid + '…', true); } catch (e) { }
        let box = null;
        for (let i = 0; i < 60 && !box; i++) { // up to ~15 s for the page to load
            box = Array.from(document.querySelectorAll('input')).find(x => /search patients/i.test(x.getAttribute('placeholder') || ''));
            if (!box) await wait(250);
        }
        if (!box) { try { showMiasToast('⚠️ Patient search box not found', false); } catch (e) { } return; }
        box.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, pid);
        box.dispatchEvent(new Event('input', { bubbles: true }));
        for (let i = 0; i < 40; i++) { // up to ~10 s for the result
            await wait(250);
            const hit = Array.from(document.querySelectorAll('.motion-list-item, [role="option"], li button, li a, a[href*="/patients/"]'))
                .filter(el => !el.closest('#mias-pv') && el.offsetParent !== null)
                .find(el => (el.textContent || '').includes(pid));
            if (hit) {
                hit.click();
                return;
            }
        }
        try { showMiasToast('⚠️ No search result for ' + pid, false); } catch (e) { }
    };
    let qp = '';
    try { qp = new URLSearchParams(location.search).get('mias_open_patient') || ''; } catch (e) { qp = ''; }
    if (/^\d{6,}$/.test(qp)) go(qp);
})();

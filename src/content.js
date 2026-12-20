// [NO AUTO-APPROVE BUILD] auto-run is locked off: nothing can switch it on, so the
// watchdog / auto-skip chain never runs. Next, Analyze and Approve are one-step actions.
(function () { try {
  sessionStorage.setItem('mias_auto_running', 'false');
  var _set = Storage.prototype.setItem;
  Storage.prototype.setItem = function (k, v) { if (k === 'mias_auto_running') v = 'false'; return _set.call(this, k, v); };
} catch (e) {} })();

// Anti-throttling hack: Fool the page into thinking it's always visible so it doesn't pause in background tabs
(function () {
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('anti_throttling.js');
    script.onload = function () { this.remove(); };
    document.documentElement.appendChild(script);
})();
// Global state variables for the analysis process
let previousReportData = null; // To store the content of the last processed report for comparison
let modalObserverInterval = null; // Holds the ID of the setInterval for polling
let lastModalContent = ''; // Stores the last known HTML of the modal body to detect changes
let nextRowIndex = 0; // Tracks the next row to be opened by the 'n' shortcut
let currentPid = null; // Store current Patient ID for history checks

// --- PERFORMANCE UTILITIES ---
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

// --- SETTINGS CONFIG ---
let miasConfig = {
    activeProfile: 'cardiac',
    profiles: {
        'cardiac': [
            { key: 'TROP-I', label: 'TROPONIN' },
            { key: 'CKMB', label: 'CKMB' },
            { key: 'NT PRO BNP', label: 'NT PRO BNP' }
        ],
        'custom': []
    }
};

// Initial load from storage (Chrome Extension only)
if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get('mias_config', (data) => {
        if (data.mias_config) {
            miasConfig = data.mias_config;
        }
    });
}

// --- LANDING PAGE INTERCEPTOR (Capture Submitted By) ---
if (window.location.href.includes('DynDiagnosis.aspx')) {
    document.addEventListener('click', (e) => {
        const userItem = e.target.closest('.col-md-6.user');
        if (userItem) {
            const details = userItem.querySelector('.user-details');
            if (details) {
                const pTags = details.querySelectorAll('p');
                for (const p of pTags) {
                    if (p.textContent.includes('Submitted by:')) {
                        const name = p.querySelector('strong')?.textContent.trim();
                        if (name) {
                            localStorage.setItem('mias_last_submitted_by', name);
                            console.log('✅ [MIAS] Captured Submitted By:', name);
                        }
                    }
                }
            }
        }
    }, true);
}

// Listener for settings updates from the popup (Chrome Extension only)
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message) => {
        if (message.type === 'CONFIG_UPDATED') {
            miasConfig = message.config;
            console.log("⚙️ MIAS Config Updated:", miasConfig);
        }
    });
}

// --- CONFIGURATION ---
// Validating and grading parameters
const testCount = { "CARDIAC PROFILE": 2, "RENAL FUNCTION TEST (RFT)": 3, "Liver Function Test": 8, "Urine Protein Creatinine Ratio": 3, "Free T3, T4 & TSH": 3, "Electrolytes": 4, "FERTILITY HORMONES": 3, "Serum Bilirubin - Total, Direct": 2, "PANCREAS PROFILE": 2, "Lipid Profile": 6 };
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
        criticallyMin: 120, min: 137, max: 145, criticallyMax: 160,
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
        criticallyMin: 80, min: 102, max: 108, criticallyMax: 120,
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
    "TROP-I": { min: 0.034, max: 0.12, criticallyMax: 0.2 },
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
        "HDL Cholesterol Direct"
    ],
    "LDL Cholesterol (Direct)": [
        "LDL",
        "LDL Cholesterol",
        "LDL-C",
        "LDL Cholesterol Direct",
        "LDL Cholesterol (Calculated)",
        "LDL Cholesterol Calculated",
        "LDL Cholesterol (Calc)"
    ],
    "SERUM - VLDL": [
        "VLDL",
        "VLDL Cholesterol",
        "VLDL-C",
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
        "TROP I"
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
    ]
};

const displayReferenceRanges = {
    "Glucose": {
        "range": "FBS (Fasting): 70 - 100 mg/dl<br>Postprandial: 70 - 140 mg/dl<br>Random: 70 - 140 mg/dl",
        "unit": "mg/dl",
        "critical": "Adult &lt; 40 or &gt; 500<br>Children &lt; 46 or &gt; 445<br>Newborn &lt; 30 or &gt; 325",
        "scope": true
    },
    "Urea": {
        "range": "17 - 43 mg/dl",
        "unit": "mg/dl",
        "critical": "&gt; 214",
        "scope": true
    },
    "Creatinine": {
        "range": "Female: 0.5 - 1.1 mg/dl<br>Male: 0.6 - 1.2 mg/dl<br>Children: 0.3 - 0.7 mg/dl",
        "unit": "mg/dl",
        "critical": "Adult &gt; 5<br>Children &gt; 3.8",
        "scope": true
    },
    "Uric Acid": {
        "range": "2.50 - 7.0 mg/dl",
        "unit": "mg/dl",
        "critical": "Adult &gt; 13<br>Children &gt; 12",
        "scope": true
    },
    "Total Bilirubin": {
        "range": "0.2 - 1.3 mg/dl",
        "unit": "mg/dl",
        "critical": "Adult &gt; 5<br>Newborn &gt; 15",
        "scope": true
    },
    "Total Bilirubin (Newborn)": {
        "range": "Term: 1.0 - 12.0 mg/dl<br>Preterm: 1.0 - 10.0 mg/dl",
        "unit": "mg/dl",
        "critical": "Newborn &gt; 15",
        "scope": true
    },
    "Total Protein": {
        "range": "6 - 8 g/dl",
        "unit": "g/dl",
        "critical": "&lt; 3.4 or &gt; 9.5",
        "scope": true
    },
    "Albumin": {
        "range": "3.5 - 5 g/dl",
        "unit": "g/dl",
        "critical": "&lt; 1.7 or &gt; 6.8",
        "scope": true
    },
    "AST": {
        "range": "14 - 36 IU/L",
        "unit": "IU/L",
        "critical": "&gt; 1000",
        "scope": true
    },
    "ALT": {
        "range": "5 - 50 IU/L",
        "unit": "IU/L",
        "critical": "&gt; 1000",
        "scope": true
    },
    "ALP": {
        "range": "38 - 126 IU/L",
        "unit": "IU/L",
        "critical": "&gt; 500",
        "scope": true
    },
    "Sodium": {
        "range": "137 - 145 mEq/L",
        "unit": "mEq/L",
        "critical": "&lt; 120 or &gt; 160",
        "scope": true
    },
    "Potassium": {
        "range": "Adult: 3.5 - 5.0 mEq/L<br>Newborn: 3.9 - 5.9 mEq/L",
        "unit": "mEq/L",
        "critical": "Adult &lt; 2.8 or &gt; 6.2<br>Newborn &lt; 2.8 or &gt; 7.8",
        "scope": true
    },
    "Chloride": {
        "range": "96 - 106 mEq/L",
        "unit": "mEq/L",
        "critical": "&lt; 80 or &gt; 120",
        "scope": true
    },
    "Bicarbonate": {
        "range": "21 - 28 mEq/L",
        "unit": "mEq/L",
        "critical": "&lt; 15 or &gt; 35",
        "scope": true
    },
    "Cholesterol": {
        "range": "&lt; 200 mg/dl",
        "unit": "mg/dl",
        "critical": "&gt; 500",
        "scope": true
    },
    "Triglycerides": {
        "range": "&lt; 150 mg/dl",
        "unit": "mg/dl",
        "critical": "&gt; 500",
        "scope": true
    },
    "HDL": {
        "range": "Male: &gt; 45 mg/dl<br>Female: &gt; 55 mg/dl",
        "unit": "mg/dl",
        "critical": "",
        "scope": true
    },
    "Troponin I": {
        "range": "0.034 - 0.120 ng/ml",
        "unit": "ng/ml",
        "critical": "&gt; 0.20",
        "scope": true
    },
    "CK-MB": {
        "range": "&lt; 3.38 ng/ml",
        "unit": "ng/ml",
        "critical": "",
        "scope": true
    },
    "LH": {
        "range": "Follicular phase: 2.58 - 12.1 mIU/ml<br>Midcycle peak: 27.3 - 96.9 mIU/ml<br>Luteal phase: 0.83 - 15.5 mIU/ml<br>Postmenopausal: 13.1 - 86.5 mIU/ml<br>Male: 1.5 - 9.5 mIU/ml",
        "unit": "mIU/ml",
        "critical": "",
        "scope": true
    },
    "FSH": {
        "range": "Follicular phase: 1.98 - 11.6 mIU/ml<br>Midcycle peak: 5.14 - 23.4 mIU/ml<br>Luteal phase: 1.38 - 9.58 mIU/ml<br>Post-menopausal: 21.5 - 131 mIU/ml<br>Male: 1.55 - 9.74 mIU/ml",
        "unit": "mIU/ml",
        "critical": "",
        "scope": true
    },
    "Prolactin": {
        "range": "Non-pregnant: 3.0 - 18.6 ng/ml<br>Pregnant: &lt; 9.7 - 208.5 ng/ml<br>Post-menopausal: 1.5 - 18.5 ng/ml<br>Male: 3.7 - 17.9 ng/ml",
        "unit": "ng/ml",
        "critical": "",
        "scope": true
    },
    "Iron": {
        "range": "Male: 80 - 180 &micro;g/dl<br>Female: 60 - 160 &micro;g/dl",
        "unit": "&micro;g/dl",
        "critical": "",
        "scope": true
    },
    "TIBC": {
        "range": "Male: 261 - 462 &micro;g/dl<br>Female: 265 - 497 &micro;g/dl",
        "unit": "&micro;g/dl",
        "critical": "",
        "scope": true
    },
    "LDL": {
        "range": "Normal: &lt; 130 mg/dl<br>Diabetic &amp; Hypertensive: &lt; 100 mg/dl",
        "unit": "mg/dl",
        "critical": "",
        "scope": true
    },
    "Free T4": {
        "range": "0.78 - 2.19 ng/dl",
        "unit": "ng/dl",
        "critical": "&gt; 3.5",
        "scope": true
    },
    "VLDL": {
        "range": "7 - 30 mg/dl",
        "unit": "mg/dl",
        "critical": "",
        "scope": true
    },
    "Transferrin": {
        "range": "206 - 381 mg/dl",
        "unit": "mg/dl",
        "critical": "",
        "scope": true
    },
    "Free T3": {
        "range": "2.77 - 5.27 pg/ml",
        "unit": "pg/ml",
        "critical": "",
        "scope": true
    },
    "TSH": {
        "range": "0.46 - 4.68 mIU/ml",
        "unit": "mIU/ml",
        "critical": "",
        "scope": true
    },
    "Calcium": {
        "range": "Adult: 9 - 11 mg/dl<br>Newborn: 7.6 - 10.4 mg/dl",
        "unit": "mg/dl",
        "critical": "Adults &lt; 6.6 or &gt; 14<br>Children &lt; 6.5 or &gt; 12.7",
        "scope": true
    },
    "Phosphorus": {
        "range": "Adult: 3 - 4.5 mg/dl<br>Newborn: 4.3 - 9.3 mg/dl<br>Child: 4.5 - 6.5 mg/dl",
        "unit": "mg/dl",
        "critical": "&lt; 1 or &gt; 9",
        "scope": true
    },
    "CA-125": {
        "range": "&lt; 35 U/ml",
        "unit": "U/ml",
        "critical": "",
        "scope": true
    },
    "CA 19-9": {
        "range": "&lt; 37 U/ml",
        "unit": "U/ml",
        "critical": "",
        "scope": true
    },
    "CEA": {
        "range": "Non-smokers: &lt; 3 ng/ml<br>Smokers: &lt; 5 ng/ml",
        "unit": "ng/ml",
        "critical": "",
        "scope": true
    },
    "Total Beta-hCG": {
        "range": "Normal: &lt; 25 mIU/ml",
        "unit": "mIU/ml",
        "critical": "",
        "scope": true
    },
    "Total PSA": {
        "range": "40 - 49 yrs: &lt; 2.5 ng/ml<br>50 - 59 yrs: &lt; 3.5 ng/ml<br>60 - 69 yrs: &lt; 4.5 ng/ml<br>70 - 79 yrs: &lt; 6.5 ng/ml",
        "unit": "ng/ml",
        "critical": "",
        "scope": true
    },
    "AFP": {
        "range": "Normal: &lt; 7.51 ng/ml",
        "unit": "ng/ml",
        "critical": "",
        "scope": true
    },
    "Vitamin B12": {
        "range": "Normal: 239 - 931 pg/ml",
        "unit": "pg/ml",
        "critical": "",
        "scope": true
    },
    "Vitamin D": {
        "range": "&lt; 20 ng/ml: Deficient<br>20 - 30 ng/ml: Insufficient<br>30 - 100 ng/ml: Sufficient",
        "unit": "ng/ml",
        "critical": "",
        "scope": true
    },
    "Ferritin": {
        "range": "Male: 17.9 - 464 ng/ml<br>Female &lt; 50 yrs: 6.24 - 137 ng/ml<br>Female &gt; 50 yrs: 11.1 - 264 ng/ml",
        "unit": "ng/ml",
        "critical": "",
        "scope": true
    },
    "NT-proBNP": {
        "range": "22 - &lt; 50 yrs: 450 pg/ml (Rule-in)<br>50 - &lt; 75 yrs: 900 pg/ml (Rule-in)<br>&gt; 75 yrs: 1800 pg/ml (Rule-in)<br>All ages: 300 pg/ml (Rule-out)",
        "unit": "pg/ml",
        "critical": "Up to 50 yrs &gt; 450<br>50 to 75 yrs &gt; 900<br>&gt; 75 yrs &gt; 1800",
        "scope": true
    },
    "Homocysteine": {
        "range": "Male: 6.6 - 14.8 &micro;mol/L<br>Female: 4.7 - 12.6 &micro;mol/L",
        "unit": "&micro;mol/L",
        "critical": "",
        "scope": true
    },
    "Ammonia": {
        "range": "Adult: 10 - 80 &micro;g/dl<br>Child: 40 - 80 &micro;g/dl<br>Newborn: 90 - 150 &micro;g/dl",
        "unit": "&micro;g/dl",
        "critical": "Newborn (&lt; 1 month) &gt; 340<br>Above 1 year &gt; 150<br>Adult &gt; 150",
        "scope": true
    },
    "Lithium": {
        "range": "Therapeutic: 0.6 - 1.2 mmol/L<br>Potentially toxic: &gt; 1.5 mmol/L<br>Severely toxic: &gt; 2.5 mmol/L",
        "unit": "mmol/L",
        "critical": "",
        "scope": true
    },
    "Intact PTH": {
        "range": "10 - 65 pg/ml",
        "unit": "pg/ml",
        "critical": "",
        "scope": true
    },
    "HbA1c": {
        "range": "Nondiabetic: 4% - 5.6%<br>Pre-diabetic: 5.7 - 6.4%<br>Good control: &lt; 7%<br>Fair control: 7% - 8%<br>Poor control: &gt; 8%",
        "unit": "%",
        "critical": "",
        "scope": true
    },
    "Amylase": {
        "range": "&lt; 100 IU/L",
        "unit": "IU/L",
        "critical": "&gt; 200",
        "scope": true
    },
    "Magnesium": {
        "range": "1.6 - 2.3 mg/dl",
        "unit": "mg/dl",
        "critical": "&lt; 1 or &gt; 4.7",
        "scope": true
    },
    "CRP": {
        "range": "&lt; 10 mg/L",
        "unit": "mg/L",
        "critical": "",
        "scope": true
    },
    "Total Testosterone": {
        "range": "Males 20-49 yrs: 132 - 813 ng/dl<br>Males &gt;50 yrs: 71.8 - 623 ng/dl<br>Females (normal menstrual cycle): 5.71 - 77.0 ng/dl",
        "unit": "ng/dl",
        "critical": "",
        "scope": false
    },
    "Free Testosterone": {
        "range": "Male 20-39 yrs: 9.1 - 32.2 pg/mL; 40-59 yrs: 5.7 - 30.7 pg/mL<br>Female 20-39 yrs: 0.1 - 6.3 pg/mL; 40-59 yrs: 0.2 - 4.1 pg/mL",
        "unit": "pg/mL",
        "critical": "",
        "scope": false
    },
    "Progesterone": {
        "range": "Male: 0.3 - 1.3 ng/mL<br>Female - Follicular: 0.17 - 1.45 ng/mL<br>Female - Ovulatory: 0.7 - 3.3 ng/mL<br>Female - Luteal: 3.40 - 25.66 ng/mL<br>Female - Post-menopause: &lt; 0.6 ng/mL",
        "unit": "ng/mL",
        "critical": "",
        "scope": false
    },
    "Estradiol": {
        "range": "Male: &lt; 56 pg/mL<br>Female - Follicular: &lt; 112 pg/mL<br>Female - Luteal: 31 - 272 pg/mL<br>Female - Ovulatory: 36 - 502 pg/mL<br>Female - Post-menopause: &lt; 80 pg/mL",
        "unit": "pg/mL",
        "critical": "",
        "scope": false
    },
    "Unconjugated Estriol": {
        "range": "Pregnancy 28-35 weeks: 4.47 - 24.8 ng/mL<br>Pregnancy 36-40 weeks: 7.58 - 26.65 ng/mL",
        "unit": "ng/mL",
        "critical": "",
        "scope": false
    },
    "Insulin": {
        "range": "Adult: 6 - 26 &micro;IU/ml<br>Newborn: 3 - 20 &micro;IU/ml",
        "unit": "&micro;IU/ml",
        "critical": "",
        "scope": false
    },
    "C-Peptide": {
        "range": "0.727 - 1.89 ng/ml",
        "unit": "ng/ml",
        "critical": "",
        "scope": false
    },
    "Placental Growth Factor (PlGF)": {
        "range": "1st trimester (11-13 wks): ~20 - 100 pg/mL<br>2nd trimester (14-26 wks): ~100 - 300 pg/mL<br>3rd trimester (27-34 wks peak): ~300 - 700 pg/mL",
        "unit": "pg/mL",
        "critical": "",
        "scope": false
    },
    "Growth Hormone": {
        "range": "Adult: &lt; 10 ng/mL<br>Children: &lt; 20 ng/mL",
        "unit": "ng/mL",
        "critical": "",
        "scope": false
    },
    "Aldosterone": {
        "range": "Adult (18-99 yrs): 3.1 - 35.4 ng/dL<br>15-17 yrs: 3.0 - 32.0 ng/dL<br>10-11 yrs: &lt; 15.0 ng/dL<br>1-5 yrs: &lt; 36.0 ng/dL",
        "unit": "ng/dL",
        "critical": "",
        "scope": false
    },
    "Erythropoietin": {
        "range": "3.22 - 31.9 mIU/mL",
        "unit": "mIU/mL",
        "critical": "",
        "scope": false
    },
    "Anti-TPO Antibody": {
        "range": "&lt; 35 IU/mL",
        "unit": "IU/mL",
        "critical": "",
        "scope": false
    },
    "Anti-Thyroglobulin Antibody": {
        "range": "&lt; 114 IU/mL",
        "unit": "IU/mL",
        "critical": "",
        "scope": false
    },
    "Anti-TSH Receptor Antibody": {
        "range": "&lt; 1.71 IU/L",
        "unit": "IU/L",
        "critical": "",
        "scope": false
    },
    "AMH": {
        "range": "Male &lt;11 yrs: 38 - 290 ng/mL<br>Male 11-20 yrs: 2 - 100 ng/mL<br>Male &gt;20 yrs: 0.6 - 19.5 ng/mL<br>Female &lt;11 yrs: &lt; 10.5 ng/mL<br>Female 11-20 yrs: 0.9 - 12 ng/mL<br>Female 21-30 yrs: 0.5 - 11.5 ng/mL<br>Female 31-40 yrs: 0.2 - 11 ng/mL<br>Female 41-50 yrs: &lt; 4 ng/mL<br>Female &gt;50 yrs: &lt; 0.4 ng/mL",
        "unit": "ng/mL",
        "critical": "",
        "scope": false
    },
    "Inhibin A": {
        "range": "Female - Early Follicular (-14 to -10): 1.61 - 19.22 pg/mL<br>Female - Mid Follicular (-9 to -4): 3.94 - 35.31 pg/mL<br>Female - Late Follicular (-3 to -1): 10.26 - 97.62 pg/mL<br>Female - Mid-Cycle (Day 0, LH surge): 17.53 - 104.38 pg/mL<br>Female - Early Luteal (1 to 3): 16.81 - 112.47 pg/mL<br>Female - Mid Luteal (4 to 11): 3.92 - 95.65 pg/mL<br>Female - Late Luteal (12 to 14): 2.95 - 51.42 pg/mL<br>Postmenopausal Female: &lt; 1.00 - 2.34 pg/mL<br>Male: &lt; 1.00 - 2.12 pg/mL",
        "unit": "pg/mL",
        "critical": "",
        "scope": false
    },
    "Inhibin B": {
        "range": "Male 12-65 yrs: 20.25 - 272.14 pg/mL<br>Female 1-10 yrs: &lt; 10 - 48.33 pg/mL<br>Female 11-50 yrs: 12.35 - 100.63 pg/mL<br>Female &gt;50 yrs: &lt; 10 - 18.27 pg/mL",
        "unit": "pg/mL",
        "critical": "",
        "scope": false
    },
    "Total T3": {
        "range": "0.6 - 1.8 ng/mL (or 600 - 1800 pg/mL)",
        "unit": "ng/mL",
        "critical": "",
        "scope": false
    },
    "Total T4": {
        "range": "45 - 126 ng/mL",
        "unit": "ng/mL",
        "critical": "",
        "scope": false
    },
    "Bile Acids": {
        "range": "Fasting: 2 - 10 &micro;mol/L<br>Random: 4.7 - 20.2 &micro;mol/L",
        "unit": "&micro;mol/L",
        "critical": "",
        "scope": false
    },
    "Serum Copper": {
        "range": "Male: 70 - 150 &micro;g/dl<br>Female: 80 - 155 &micro;g/dl",
        "unit": "&micro;g/dl",
        "critical": "",
        "scope": false
    },
    "Serum Cortisol": {
        "range": "Before 10 am: 5 - 23 &micro;g/dL<br>After 5 pm: 1.7 - 14.1 &micro;g/dL",
        "unit": "&micro;g/dl",
        "critical": "",
        "scope": false
    },
    "ADA": {
        "range": "&lt; 40 U/L",
        "unit": "U/L",
        "critical": "",
        "scope": false
    },
    "LDH": {
        "range": "120 - 246 U/L",
        "unit": "U/L",
        "critical": "",
        "scope": false
    },
    "Lactate": {
        "range": "0.7 - 2.1 mmol/L",
        "unit": "mmol/L",
        "critical": "",
        "scope": false
    },
    "VMA": {
        "range": "&lt; 68.6 &micro;mol/24-hrs",
        "unit": "&micro;mol/24-hrs",
        "critical": "",
        "scope": false
    },
    "Metanephrines": {
        "range": "Up to 5.5 &micro;mol/24-hrs",
        "unit": "&micro;mol/24-hrs",
        "critical": "",
        "scope": false
    },
    "CK-Total": {
        "range": "Female: 30 - 135 U/L<br>Male: 55 - 170 U/L",
        "unit": "U/L",
        "critical": "",
        "scope": false
    },
    "Urine Protein": {
        "range": "Spot: &lt; 150 mg/dl<br>24 Hrs: &lt; 150 mg/day",
        "unit": "mg/dl",
        "critical": "",
        "scope": false
    },
    "Urine Urea": {
        "range": "Spot Male: 145 - 1542 mg/dl<br>Spot Female: 132 - 1629 mg/dl",
        "unit": "mg/dl",
        "critical": "",
        "scope": false
    },
    "Urine Creatinine": {
        "range": "Spot Male: 20 - 320 mg/dl, Spot Female: 20 - 275 mg/dl<br>24 Hrs Male: 800 - 2000 mg/day, Female: 600 - 1800 mg/day",
        "unit": "mg/dl",
        "critical": "",
        "scope": false
    },
    "Urine Calcium": {
        "range": "Spot Male: 0.9 - 37.9 mg/dl, Spot Female: 0.5 - 35.7 mg/dl<br>24 Hrs: Infant/Child up to 6 mg/kg/day; Calcium-free diet 5-40 mg/day; Low-Average Ca diet 50-150 mg/day; Average Ca diet 100-300 mg/day",
        "unit": "mg/dl",
        "critical": "",
        "scope": false
    },
    "Urine Phosphorus": {
        "range": "24 Hrs Male: 5 - 189, Female: 7 - 148",
        "unit": "mg/day",
        "critical": "",
        "scope": false
    },
    "Urine Uric Acid": {
        "range": "Spot Male&lt;40: 9-63 mg/dl, Male&ge;40: 6-114 mg/dl<br>Spot Female&lt;40: 6-71 mg/dl, Female&ge;40: 4-93 mg/dl<br>24 Hrs Average diets: 250-750 mg/day; Purine-free diet Male: &lt;420 mg/day, Female slightly lower",
        "unit": "mg/dl",
        "critical": "",
        "scope": false
    },
    "Urine Sodium": {
        "range": "Spot Male&lt;40: 25-301 mEq/L, Male&ge;40: 18-214 mEq/L<br>Spot Female&lt;40: 15-267 mEq/L, Female&ge;40: 15-237 mEq/L<br>24 Hrs: 40-220 mEq/day",
        "unit": "mmol/L",
        "critical": "",
        "scope": false
    },
    "Urine Potassium": {
        "range": "Spot Male&lt;40: 11-80 mEq/L, Male&ge;40: 17-99 mEq/L<br>Spot Female&lt;40: 17-145 mEq/L, Female&ge;40: 22-164 mEq/L<br>24 Hrs: 25-125 mEq/day",
        "unit": "mmol/L",
        "critical": "",
        "scope": false
    },
    "Urine Microalbumin": {
        "range": "Normal: &lt; 30 mg/dl<br>(30 - 300 mg/dl: moderately increased; &gt; 300 mg/dl: severely increased)",
        "unit": "mg/dl",
        "critical": "",
        "scope": false
    },
    "Folic Acid": {
        "range": "Normal adults: 2.76 - &gt;20 ng/ml<br>Folate-deficient patients: 1.04 - 2.79 ng/ml",
        "unit": "ng/ml",
        "critical": "",
        "scope": false
    }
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





// --- YOUR CODE ADDED HERE ---
// Override native dialogs to prevent them from blocking the script.
window.alert = function () { console.log("🤖 Alert popup was automatically suppressed."); };
window.confirm = function () { console.log("🤖 Confirm popup was automatically accepted."); return true; };
window.prompt = function () { console.log("🤖 Prompt popup was automatically dismissed."); return null; };
// --- END OF ADDED CODE ---


/**
 * ==================================================================================
 * CORE FUNCTIONS
 * ==================================================================================
 */

// Function to count rows and send the update to the background script
const countAndSend = () => {
    const table = document.querySelector('#tblpending');
    let rowCount = 0;
    if (table) {
        const tbody = table.querySelector('tbody');
        rowCount = tbody ? tbody.children.length : table.getElementsByTagName('tr').length;
    }
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({
            type: 'COUNT_UPDATE',
            count: rowCount
        });
    }
};

/**
 * HISTORIC CREATININE CHECK FUNCTION
 * UPDATED: Now tries to fetch 'StatsGraph.aspx' which usually contains the numeric data table.
 */
/**
 * Loads the StatsGraph page in a hidden iframe to fetch Historic Creatinine.
 * @param {string} profileUrl - The URL of the StatsGraph page.
 * @returns {Promise<number|null>} - Returns the Creatinine value if found, otherwise null.
 */
/**
 * Loads the patient profile in a hidden iframe to fetch Historic Creatinine.
 * @param {string} profileUrl - The URL of the patient profile (Casesheetview.aspx).
 * @returns {Promise<number|null>} - Returns the Creatinine value if found, otherwise null.
 */

/**
 * Loads the patient profile in a hidden iframe to fetch Historic Creatinine.
 * @param {string} profileUrl - The URL of the patient profile (Casesheetview.aspx).
 * @returns {Promise<number|null>} - Returns the Creatinine value if found, otherwise null.
 */
/**
 * Loads the patient profile in a hidden iframe to fetch Historic Creatinine.
 * @param {string} profileUrl - The URL of the patient profile (Casesheetview.aspx).
 * @returns {Promise<number|null>} - Returns the Creatinine value if found, otherwise null.
 */
/**
 * Loads the patient profile in a hidden iframe to fetch Historic Creatinine.
 * UPDATED: Extracts Date and Shows Popup on Page.
 * @param {string} profileUrl - The URL of the patient profile (Casesheetview.aspx).
 */
/**
 * Loads the patient profile in a hidden iframe to fetch Historic Creatinine.
 * UPDATED: Extracts Name, PID, Date, and Value for the popup.
 * @param {string} profileUrl - The URL of the patient profile (Casesheetview.aspx).
 */
/**
 * Loads the patient profile in a hidden iframe to fetch Historic Parameters.
 * @param {string} profileUrl - The URL of the patient profile (Casesheetview.aspx).
 * @param {object} targetParams - Object with parameter names as keys and null as values.
 */
async function fetchHistoricParameters(profileUrl, targetParams, configParams = [], onResult = null, expectedPid = '') {
    console.log(`🔍 [History Check] Loading background profile for parameters: ${Object.keys(targetParams).join(', ')}`);
    console.log(`🔗 [History Check] Full URL: ${window.location.origin}${profileUrl.startsWith('/') ? '' : window.location.pathname.replace(/\/[^\/]*$/, '/')}${profileUrl}`);

    return new Promise((resolve) => {
        const iframe = document.createElement('iframe');
        iframe.style.display = 'none';
        iframe.sandbox = "allow-scripts allow-same-origin allow-forms"; // Prevent top-level redirects/tabs
        iframe.src = profileUrl;
        document.body.appendChild(iframe);

        const cleanup = (results) => {
            if (document.body.contains(iframe)) iframe.remove();
            resolve(results);
        };

        setTimeout(() => {
            console.warn("⚠️ [History Check] Timed out after 45s.");
            cleanup(targetParams);
        }, 45000);

        iframe.onload = async () => {
            console.log("📄 [History Check] Background page loaded. Polling for content...");
            try {
                const doc = iframe.contentDocument || iframe.contentWindow.document;

                // --- PID Verification in Background Page ---
                const getBackgroundPid = () => {
                    const exactSelectors = [
                        '#pagemainheader > div > div > div.col-md-6 > span:nth-child(3)',
                        '.normalalertheader > div > div.col-md-6 > span:nth-child(3)',
                        '.normalalertheader .col-md-6 > span:nth-child(3)',
                        '#pagemainheader .col-md-6 > span:nth-child(3)'
                    ];
                    for (const sel of exactSelectors) {
                        const pidSpan = doc.querySelector(sel);
                        if (pidSpan) {
                            const txt = pidSpan.innerText.trim().replace(/\s/g, '');
                            if (/^\d+$/.test(txt) && txt.length >= 6) return txt;
                        }
                    }
                    const spans = Array.from(doc.querySelectorAll('.col-md-6 span, #pagemainheader span, .normalalertheader span'));
                    for (const span of spans) {
                        const txt = span.innerText.trim().replace(/\s/g, '');
                        if (txt.length === 12 && /^\d{12}$/.test(txt)) return txt;
                    }
                    return null;
                };

                const bgPid = getBackgroundPid();

                // Require exact match to prevent collisions with longer PIDs ending in the same digits
                const isMatch = expectedPid ? (bgPid === expectedPid) : true;

                if (isMatch && expectedPid) {
                    console.log(`✅ [PID Verify] Background casesheet PID (${bgPid}) matches expected PID (${expectedPid})`);
                } else if (bgPid && expectedPid && !isMatch) {
                    console.error(`❌ [PID Mismatch] Background PID: ${bgPid}, Expected: ${expectedPid}`);
                    summaryDiv = document.getElementById('mias-live-summary');
                    if (summaryDiv) summaryDiv.innerText += `❌ ERROR: Casesheet loaded for WRONG patient (Found: ${bgPid})\n`;
                    cleanup({ _error: 'PID_MISMATCH' });
                    return;
                } else {
                    console.warn(`⚠️ [PID Verify] Could not extract PID from background casesheet to verify.`);
                }
                // -----------------------------------------

                // Smart poll: wait for DOM to be ready instead of fixed 3s
                const pollFor = (checkFn, maxMs = 5000, interval = 300) => {
                    return new Promise(resolve => {
                        const start = Date.now();
                        const check = () => {
                            const result = checkFn();
                            if (result) return resolve(result);
                            if (Date.now() - start > maxMs) return resolve(null);
                            setTimeout(check, interval);
                        };
                        check();
                    });
                };

                // Poll for the investigation tab (up to 3s)
                const historyTab = await pollFor(() => {
                    let tab = doc.querySelector('a[href="#tab6"], a[href="#tab_6"], a[href="#tab5"], a[href="#tab_5"], a[href="#tab4"], a[href="#tab_4"]');
                    if (tab) return tab;
                    const allLinks = Array.from(doc.querySelectorAll('a, button, li'));
                    return allLinks.find(el => {
                        const txt = el.innerText.toLowerCase();
                        return txt.includes('investigation') || txt.includes('laboratory') ||
                            txt.includes('lab result') || txt.includes('clinical') ||
                            txt.includes('history');
                    });
                }, 3000);

                if (!historyTab) {
                    console.error("❌ [History Check] Investigation/Lab tab not found in Case Sheet.");
                    cleanup(targetParams);
                    return;
                }

                console.log(`🖱️ [History Check] Clicking "${historyTab.innerText.trim()}" tab...`);
                historyTab.click();

                // Poll for table rows instead of fixed 5s wait (up to 8s)
                const tableSelectors = ['#tbldvinvestigation', '#tbodydvinvestigation', '.table-responsive table', '.widget-content table', 'table'];
                const rows = await pollFor(() => {
                    for (const sel of tableSelectors) {
                        const el = doc.querySelector(sel);
                        if (el) {
                            const potentialRows = Array.from(el.querySelectorAll('tr'));
                            if (potentialRows.length > 1) {
                                console.log(`📊 [History Check] Found ${potentialRows.length} rows using: ${sel}`);
                                return potentialRows;
                            }
                        }
                    }
                    return null;
                }, 8000, 400);

                if (!rows || rows.length === 0) {
                    console.warn("⚠️ [History Check] No results table found after polling.");
                    cleanup(targetParams);
                    return;
                }

                const ACTION_COL_INDEX = 9;

                const getValueFromRow = async (row, colIndex) => {
                    let viewBtn = row.cells[colIndex]?.querySelector('button');
                    if (!viewBtn) viewBtn = row.querySelector('button');
                    if (viewBtn) {
                        try {
                            // Clear stale result before clicking new button
                            const oldSpan = doc.querySelector('#splabtestresult');
                            if (oldSpan) oldSpan.innerText = '';

                            viewBtn.click();
                            // Poll for NEW result value (up to 2s)
                            const valSpan = await pollFor(() => {
                                let sp = doc.querySelector('#splabtestresult');
                                if (sp && sp.innerText.trim()) return sp;
                                const nestedIframe = doc.querySelector('#ifrmlabtest');
                                if (nestedIframe) {
                                    try {
                                        const nestedDoc = nestedIframe.contentDocument || nestedIframe.contentWindow.document;
                                        sp = nestedDoc.querySelector('#splabtestresult');
                                        if (sp && sp.innerText.trim()) return sp;
                                    } catch (e) { }
                                }
                                return null;
                            }, 2000, 200);

                            const valText = valSpan ? valSpan.innerText.trim() : null;
                            const cleanText = valText ? valText.replace(/[<>]/g, '').trim() : null;
                            const val = cleanText ? parseFloat(cleanText) : NaN;

                            const closeBtn = doc.querySelector('#btnlabtestclose');
                            if (closeBtn) closeBtn.click();
                            await new Promise(r => setTimeout(r, 300));

                            return !isNaN(val) ? val : null;
                        } catch (err) {
                            console.warn("⚠️ Modal extraction failed:", err);
                        }
                    }
                    return null;
                };

                const results = { ...targetParams };
                const totalParams = Object.keys(results).length;
                let foundAll = 0;
                console.log(`🧐 Scanning ${rows.length} rows for ${totalParams} parameters...`);

                for (const row of rows) {
                    // Early exit: stop if all parameters already found
                    if (foundAll >= totalParams) {
                        console.log("🎉 All parameters found! Stopping early.");
                        break;
                    }

                    const cells = row.querySelectorAll('td');
                    if (cells.length < 10) continue;

                    const text = cells[3].innerText.toUpperCase();

                    const statusCell = row.cells[7]?.innerText.toUpperCase() || "";
                    if (statusCell.includes("REJECTED")) continue;

                    for (const paramKey of Object.keys(results)) {
                        // Skip params already found with a value
                        if (results[paramKey] !== null) continue;

                        const configParam = configParams.find(p => p.key === paramKey);
                        const matchers = [paramKey.toUpperCase()];
                        if (configParam && configParam.rowMatch) {
                            configParam.rowMatch.forEach(m => matchers.push(m.toUpperCase()));
                        }

                        if (matchers.some(m => m && text.includes(m))) {
                            console.log(`🧪 [Match Found] Row matches "${paramKey}": "${text.substring(0, 80)}"`);
                            const val = await getValueFromRow(row, ACTION_COL_INDEX);
                            if (val !== null) {
                                let dateText = cells[8]?.innerText.trim() || cells[7]?.innerText.trim() || cells[6]?.innerText.trim() || "Unknown Date";

                                const newDateTs = Date.parse(dateText) || 0;
                                const currentDateTs = results[paramKey] ? (Date.parse(results[paramKey].date) || 0) : -1;

                                if (newDateTs > currentDateTs) {
                                    console.log(`✨ [History Check] Found newer result for ${paramKey}: ${val} (${dateText})`);
                                    results[paramKey] = { value: val, date: dateText };
                                    foundAll++;
                                    if (onResult) onResult(paramKey, results[paramKey]);
                                }
                            }
                        }
                    }
                }
                cleanup(results);
            } catch (err) {
                console.error("❌ [History Check] Error:", err);
                cleanup(targetParams);
            }
        };
    });
}

/**
 * Loads the patient profile via the main UI's search form.
 */
async function fetchHistoricParametersUI(pid, targetParams, configParams = [], onResult = null, background = true) {
    console.log(`🔍 [History Check UI] Starting UI ${background ? 'background' : 'visible'} fetch for PID: ${pid}`);

    return new Promise(async (resolve) => {
        let activeResults = { ...targetParams };

        // Optional: Hide the modals while this happens so it's "in the background"
        const styleId = 'mias-bg-hide-style';
        if (background) {
            let styleEl = document.getElementById(styleId);
            if (!styleEl) {
                styleEl = document.createElement('style');
                styleEl.id = styleId;
                styleEl.innerHTML = `
                    /* Make modals invisible during automated fetch */
                    .modal-backdrop { opacity: 0 !important; }
                    .modal { opacity: 0 !important; pointer-events: none !important; }
                    #mdlpopupaction { opacity: 1 !important; pointer-events: auto !important; } /* keep original visible */
                `;
                document.head.appendChild(styleEl);
            }
        }

        const cleanup = () => {
            try {
                // Remove invisible style
                const s = document.getElementById(styleId);
                if (s) s.remove();

                const oldPatientDiv = document.getElementById('dvoldpatient');
                if (oldPatientDiv) {
                    const modal = oldPatientDiv.closest('.modal');
                    if (modal) {
                        const closeBtn = modal.querySelector('[data-dismiss="modal"]');
                        if (closeBtn) closeBtn.click();
                    }
                }
                const openModals = document.querySelectorAll('.modal.in, .modal.show');
                if (openModals.length > 0) {
                    const topModal = openModals[openModals.length - 1];
                    if (topModal.id !== 'mdlpopupaction') {
                        const closeBtn = topModal.querySelector('[data-dismiss="modal"]');
                        if (closeBtn) closeBtn.click();
                    }
                }
            } catch (e) {
                console.error("Cleanup error:", e);
            }
            resolve(activeResults);
        };

        const pollFor = (checkFn, maxMs = 5000, interval = 300) => {
            return new Promise(res => {
                const start = Date.now();
                const check = () => {
                    const result = checkFn();
                    if (result) return res(result);
                    if (Date.now() - start > maxMs) return res(null);
                    setTimeout(check, interval);
                };
                check();
            });
        };

        // 1. Try to open the search modal if it's not already visible
        let txtPid = document.getElementById('txtpidview');
        let searchBtn = document.querySelector('a[onclick*="selectpatientforview"]');

        if (!txtPid || !txtPid.offsetParent) {
            console.log("🎯 Search modal not visible, attempting to open it...");
            // Look for common search trigger icons in the MIAS header/UI
            const trigger = document.querySelector('a[href="#mdlviewpatient"], .icon-search, .fa-search, a[onclick*="viewpatient"], a[onclick*="patientsearch"]');
            if (trigger) {
                trigger.click();
            } else {
                console.warn("⚠️ Could not find a search trigger icon. Trying to proceed anyway...");
            }

            // Wait for modal to appear and populate inputs
            txtPid = await pollFor(() => {
                const el = document.getElementById('txtpidview');
                return (el && el.offsetParent) ? el : null;
            }, 3000, 300);

            searchBtn = document.querySelector('a[onclick*="selectpatientforview"]');
        }

        if (!txtPid || !searchBtn) {
            console.error("❌ UI elements for PID search not found (txtpidview or searchBtn).");
            return resolve(activeResults);
        }

        // 2. Inject PID and trigger search
        txtPid.value = pid;
        // Trigger events to ensure the site's JS picks up the change
        txtPid.dispatchEvent(new Event('input', { bubbles: true }));
        txtPid.dispatchEvent(new Event('change', { bubbles: true }));

        console.log("🖱️ Clicking search button in modal...");
        searchBtn.click();

        const userDiv = await pollFor(() => {
            const div = document.querySelector('#dvoldpatient .user');
            if (div && div.innerText.replace(/\s/g, '').includes(pid)) return div;
            if (div) return div;
            return null;
        }, 10000, 500);

        if (!userDiv) {
            console.error("❌ Patient user div not found after UI search. Logging failure.");
            return cleanup();
        }

        console.log("🖱️ Extracting link behind patient image/user div!");
        let extractedUrl = null;

        // 1. Check for href on the <a> tag
        const imgA = userDiv.querySelector('.user-pic a');
        if (imgA && imgA.href && !imgA.href.includes('javascript:void(0)') && imgA.getAttribute('href') !== '#') {
            extractedUrl = imgA.href;
            console.log("🔗 Found href link:", extractedUrl);
        }



        // 2. The REAL source: viewonlypatientdetail(ID)
        if (!extractedUrl) {
            const clickable = userDiv.closest('[onclick*="viewonlypatientdetail"]') || userDiv.querySelector('[onclick*="viewonlypatientdetail"]') || userDiv;
            const oc = clickable ? clickable.getAttribute('onclick') : null;
            if (oc && oc.includes('viewonlypatientdetail')) {
                const match = oc.match(/viewonlypatientdetail\s*\(\s*(\d+)\s*\)/);
                if (match) {
                    const id = match[1];
                    const baseUrl = /^2[2-6]/.test(pid) ? 'Casesheetview.aspx' : '../Casesheet/Casesheetview.aspx';
                    extractedUrl = `${baseUrl}?id=${id}&type=all`;
                    console.log(`🔗 Extracted exact Casesheet ID (${id}) from onclick!`);
                }
            }
        }

        // Update the live summary and log prominently
        const absoluteUrl = extractedUrl ? new URL(extractedUrl, window.location.href).href.replace('/Faculty/', '/Casesheet/') : null;
        if (absoluteUrl) {
            console.log(`%c🚀 COMPLETE LINK FROM IMAGE: ${absoluteUrl}`, "color: #007bff; font-weight: bold; font-size: 14px;");
            const summaryDiv = document.getElementById('mias-live-summary');
            if (summaryDiv) {
                summaryDiv.innerText = summaryDiv.innerText.replace(/🔗 Source:.*\n/, `🔗 Source: ${absoluteUrl}\n`);
            }
        }

        if (extractedUrl && background) {
            // Close the search results modal first to be clean
            try {
                const s = document.getElementById(styleId);
                if (s) s.remove();
                const oldPatientDiv = document.getElementById('dvoldpatient');
                if (oldPatientDiv) {
                    const modal = oldPatientDiv.closest('.modal');
                    if (modal) {
                        const closeBtn = modal.querySelector('[data-dismiss="modal"]');
                        if (closeBtn) closeBtn.click();
                    }
                }
            } catch (e) { console.error("Extraction cleanup error:", e); }

            // Extract the pure ID if it was part of the URL
            const idMatch = extractedUrl.match(/id=(\d+)/);
            const extractedId = idMatch ? idMatch[1] : null;

            // Try common base paths for the extracted ID/URL to ensure we hit the one with laboratory data
            const paths = [
                extractedUrl, // Try the one we found first
                extractedId ? `Casesheetview.aspx?id=${extractedId}&type=all` : null,
                extractedId ? `../Casesheet/Casesheetview.aspx?id=${extractedId}&type=all` : null
            ].filter(Boolean);

            let finalResults = activeResults;
            for (const bgUrl of paths) {
                console.log(`🚀 Fetching in background (iframe): ${bgUrl}`);
                const bgResults = await fetchHistoricParameters(bgUrl, targetParams, configParams, onResult, pid);
                finalResults = bgResults;
                // If we found any parameters, we can stop retrying other paths
                const foundAny = Object.values(finalResults).some(v => v !== null);
                if (foundAny) {
                    console.log("✅ Lab history found successfully in background.");
                    break;
                }
            }
            return resolve(finalResults);
        } else if (absoluteUrl && !background) {
            // Forcefully navigate the page to bypass the website's native buggy ID padding
            console.log("🖱️ Navigating to exact extracted casesheet in NEW TAB...");
            window.open(absoluteUrl, '_blank');
            return resolve(activeResults);
        } else if (!background) {
            // Fallback: Just leave the search results modal open
            console.log("📂 [History Check UI] Modal search results are now visible. Stopping automation for manual selection.");
            return resolve(activeResults);
        } else {
            console.error("❌ Could not find a link behind the image. Logging failure.");
            return cleanup();
        }
    });
}
/**
 * --- MODIFIED FOR ASSISTANT MODE ---
 * This function initiates a polling mechanism that checks the modal body for changes
 * every 0.2 seconds. When a user edit is detected, it re-runs the analysis.
 */
const analyzeAndSetGrade = () => {
    // 1. Clear any previously running interval to prevent conflicts.
    if (modalObserverInterval) {
        clearInterval(modalObserverInterval);
    }
    lastModalContent = ''; // Reset the content tracker for the new modal.
    let automatedActionTriggered = false;
    // Safety: track last action time so the watchdog can detect stalls
    window._miasLastActionTime = Date.now();

    /** Helper to auto-skip the current report and move to next */
    const autoSkipReport = (reason) => {
        if (automatedActionTriggered) return;
        automatedActionTriggered = true;
        console.log(`⚠️ Auto-skipping report: ${reason}`);
        const closeButton = document.querySelector('#mdlpopupaction .modal-header .close') || document.querySelector('#mdlpopupaction [data-dismiss="modal"]');
        if (closeButton) {
            showOnPagePopup(`⚠️ Skipping Report (${reason})...`, document.querySelector("#mdlpopupaction .modal-content"));
            let currentIdx = parseInt(sessionStorage.getItem('mias_next_row_index') || '0', 10);
            sessionStorage.setItem('mias_next_row_index', (currentIdx + 1).toString());
            window.miasRobotClosing = true;
            setTimeout(() => {
                closeButton.click();
                setTimeout(() => {
                    window.miasRobotClosing = false;
                    openNextReport();
                }, 1000);
            }, 1500);
        } else {
            // No close button found — force recovery by moving to next
            console.error("❌ Close button not found. Forcing recovery...");
            let currentIdx = parseInt(sessionStorage.getItem('mias_next_row_index') || '0', 10);
            sessionStorage.setItem('mias_next_row_index', (currentIdx + 1).toString());
            setTimeout(() => openNextReport(), 2000);
        }
    };

    /**
     * This nested function contains the core analysis logic.
     */
    const performAnalysis = () => {
        try {
            window._miasLastActionTime = Date.now();
            const modalBody = document.querySelector("#mdlpopupaction > div > div > div.modal-body");
            if (!modalBody) return;

            // --- Age & Gender Detection ---
            const modalText = modalBody.innerText;
            let patientAgeYears = null, patientAgeDays = null, patientGender = null;
            const ageGenderMatch = modalText.match(/(\d+(?:\.\d+)?)\s*(yrs?|y|months?|mths?|mo|days?|years?|d)\s*\W?\s*(MALE|FEMALE|BOY|GIRL|M|F)\b/i);
            if (ageGenderMatch) {
                const val = parseFloat(ageGenderMatch[1]);
                const unit = ageGenderMatch[2].toLowerCase();
                patientGender = ageGenderMatch[3].toUpperCase();
                if (patientGender === 'BOY' || patientGender === 'M') patientGender = 'MALE';
                if (patientGender === 'GIRL' || patientGender === 'F') patientGender = 'FEMALE';
                if (unit.startsWith('y')) { patientAgeYears = val; patientAgeDays = val * 365; }
                else if (unit.startsWith('m')) { patientAgeYears = val / 12; patientAgeDays = val * 30; }
                else if (unit.startsWith('d')) { patientAgeYears = val / 365; patientAgeDays = val; }
            }

            // Fallback: use the age/gender the script already fetched into the modal header
            if (patientAgeDays === null || patientGender === null) {
                const hdr = document.getElementById('patient-age-gender-details');
                if (hdr) {
                    const p = parseAgeGenderText((hdr.childNodes[0] ? hdr.childNodes[0].textContent : hdr.innerText) || '');
                    if (patientAgeDays === null && p.days !== null) { patientAgeYears = p.years; patientAgeDays = p.days; }
                    if (patientGender === null && p.gender) patientGender = p.gender;
                }
            }

            function matchLabel(label, ageYrs, ageDays, gender) {
                if (!label) return false;
                const L = label.toLowerCase();

                // Prevent matching severity bands as the baseline normal range
                if (L.match(/(high|low|borderline|deficient|insufficient|equivocal|diabetic|rule-in|hyper)/)) {
                    return false;
                }

                // label needs an age but the patient's age is unknown -> cannot match
                if ((ageYrs === null || ageDays === null) && /adult|child|infant|newborn|preterm|premature|[<>\u2265]|\d\s*(?:y|yr|years?|m|months?|d|days?)\b/.test(L)) return false;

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
            // --- End Age & Gender Detection ---

            const tables = modalBody.querySelectorAll("table");
            if (tables.length === 0) return;

            const currentReportData = Array.from(tables).map(tbl => tbl.innerHTML).join('');
            const isDuplicate = previousReportData && currentReportData === previousReportData;

            if (isDuplicate) {
                console.warn("⚠️ Duplicate report detected. Re-analyzing.");
                showOnPagePopup("Duplicate Report: Re-analyzing...", document.querySelector("#mdlpopupaction .modal-content"));
            }
            previousReportData = currentReportData;

            console.log(`✅ Found ${tables.length} table(s). Analyzing...`);

            let lowCount = 0, highCount = 0, criticallyLowCount = 0, criticallyHighCount = 0;
            let analysisHasError = false;
            let errorMessage = '';

            const firstTable = tables[0];
            const profileNameCell = firstTable.querySelector('tr:first-child td:nth-child(2)');
            const profileName = profileNameCell ? profileNameCell.innerText.trim() : null;

            if (profileName && testCount[profileName]) {
                const expectedRowCount = testCount[profileName];
                const actualRowCount = firstTable.rows.length - 1;
                console.log(`🧪 Profile: "${profileName}". Expected rows: ${expectedRowCount}, Found: ${actualRowCount}.`);
                if (actualRowCount !== expectedRowCount && actualRowCount < expectedRowCount + 2) {
                    const mismatchError = `Row count mismatch for ${profileName}: Found ${actualRowCount}, expected ${expectedRowCount}.`;
                    console.error(`❌ ${mismatchError}`);
                    showOnPagePopup(mismatchError, firstTable);
                    // FIXED: Row mismatch was a dead-end return — now auto-skip if in auto mode
                    if (sessionStorage.getItem('mias_auto_running') === 'true') {
                        autoSkipReport(mismatchError);
                    }
                    return;
                }
            }

            analysisLoop:
            for (const table of tables) {
                for (let rowIndex = 1; rowIndex < table.rows.length; rowIndex++) {
                    const row = table.rows[rowIndex];
                    const cells = Array.from(row.querySelectorAll("td")).map(cell => cell.innerText.trim());

                    if (cells.length > 5) {
                        const testName = cells[2]; // Parameter Name
                        const resultText = cells[5].toUpperCase();
                        const resultCell = row.cells[5];

                        resultCell.style.cssText = 'background-color:; color:; font-weight: normal;';

                        if (textBasedTests.some(t => normalizeTestName(t) === normalizeTestName(testName))) {
                            if (resultText.includes("REACTIVE")) {
                                highCount++;
                                resultCell.style.cssText = 'background-color: #ffc107; color: black; font-weight: bold;';
                            } else if (resultText.includes("NON-REACTIVE") || resultText.includes("NON REACTIVE")) {
                                resultCell.style.cssText = 'background-color: #28a745; color: white;';
                            }
                            continue;
                        }

                        const resultValue = parseFloat(resultText.replace(/[<>,]/g, '').trim());

                        // --- HISTORIC CREATININE CHECK ---
                        const testNameUpper = testName.toUpperCase();
                        if ((testNameUpper.includes("SERUM POTASSIUM") || testNameUpper.includes("POTASSIUM")) && !isNaN(resultValue)) {
                            if (resultValue > 3) {
                                console.log(`⚡ Potassium > 3 detected (${resultValue}).`);
                                if (currentPid) {
                                    addFetchCreatinineButton(currentPid);
                                } else {
                                    console.warn("Cannot fetch history: PID is null.");
                                }
                            }
                        }

                        if (isNaN(resultValue)) {
                            errorMessage = `Invalid Result for "${testName}"`;
                            analysisHasError = true;
                            showOnPagePopup(errorMessage, resultCell);
                            break analysisLoop;
                        }

                        const resolvedKey = resolveTestKey(testName);
                        if (!resolvedKey) {
                            const suggestions = suggestTestKeys(testName);
                            errorMessage = `Unknown Test: "${testName}"` + (suggestions.length ? ` (closest: ${suggestions.join(' / ')})` : '');
                            analysisHasError = true;
                            if (typeof saveUnknownTest === 'function') saveUnknownTest(testName);
                            console.log(`❓ [MIAS] ${errorMessage}`);
                            showOnPagePopup(errorMessage, resultCell);
                            break analysisLoop;
                        }
                        if (testRanges[resolvedKey].manualReview) {
                            errorMessage = `Manual review needed for "${testName}": ${testRanges[resolvedKey].manualReview}`;
                            analysisHasError = true;
                            showOnPagePopup(errorMessage, resultCell);
                            break analysisLoop;
                        }

                        if (!isNaN(resultValue)) {
                            let rangeObj = testRanges[resolvedKey];
                            if (Array.isArray(rangeObj)) rangeObj = rangeObj[rangeObj.length - 1];

                            let activeRange = { criticallyMin: rangeObj.criticallyMin, min: rangeObj.min, max: rangeObj.max, criticallyMax: rangeObj.criticallyMax };
                            const hasDemographics = !!patientGender || patientAgeDays !== null;

                            const pickBest = (list) => {
                                let bestMatch = null, bestScore = -1;
                                for (const r of list) {
                                    const score = matchLabel(r.label, patientAgeYears, patientAgeDays, patientGender);
                                    if (score !== false && score > bestScore) { bestScore = score; bestMatch = r; }
                                }
                                return bestMatch;
                            };

                            // 1) reference range for this patient's age / sex
                            if (rangeObj.ranges && rangeObj.ranges.length > 0 && hasDemographics) {
                                const bestMatch = pickBest(rangeObj.ranges);
                                if (bestMatch) {
                                    console.log(`🎯 Matched specific range for ${resolvedKey}: "${bestMatch.label}"`);
                                    Object.assign(activeRange, bestMatch);
                                    // a "display-only" sub-range replaces the base numeric limits
                                    if (bestMatch.display && bestMatch.max === undefined && bestMatch.min === undefined) {
                                        activeRange.min = undefined; activeRange.max = undefined;
                                    }
                                }
                            }
                            // 2) critical alert thresholds for this patient's age group (Adult / Children / Newborn)
                            if (rangeObj.criticalRanges && rangeObj.criticalRanges.length > 0 && hasDemographics) {
                                const bestCrit = pickBest(rangeObj.criticalRanges);
                                if (bestCrit) {
                                    console.log(`🚨 Matched critical thresholds for ${resolvedKey}: "${bestCrit.label}"`);
                                    activeRange.criticallyMin = bestCrit.criticallyMin;
                                    activeRange.criticallyMax = bestCrit.criticallyMax;
                                }
                            }
                            // null in a sub-range means "no bound"
                            ['criticallyMin', 'min', 'max', 'criticallyMax'].forEach(k => { if (activeRange[k] === null) activeRange[k] = undefined; });

                            if (activeRange.display && activeRange.max === undefined && activeRange.min === undefined) {
                                const dText = activeRange.display.replace(/[^0-9.<>]/g, '');
                                if (dText.startsWith('<')) activeRange.max = parseFloat(dText.substring(1));
                                else if (dText.startsWith('>')) activeRange.min = parseFloat(dText.substring(1));
                            }

                            const { criticallyMin, min, max, criticallyMax } = activeRange;

                            // Critical alerts are strict (per Critical Alert File): value < low  or  value > high
                            if (criticallyMin !== undefined && resultValue < criticallyMin) { criticallyLowCount++; resultCell.style.cssText = 'background-color: #dc3545; color: white; font-weight: bold;'; }
                            else if (criticallyMax !== undefined && resultValue > criticallyMax) { criticallyHighCount++; resultCell.style.cssText = 'background-color: #dc3545; color: white; font-weight: bold;'; }
                            else if (min !== undefined && resultValue < min) { lowCount++; resultCell.style.cssText = 'background-color: #ffc107; color: black; font-weight: bold;'; }
                            else if (max !== undefined && resultValue > max) { highCount++; resultCell.style.cssText = 'background-color: #ffc107; color: black; font-weight: bold;'; }
                            else { resultCell.style.cssText = 'background-color: #28a745; color: white;'; }
                        }
                    }
                }
            }

            const ddlGrade = document.querySelector("#cphbody_ddlgrade");
            if (!ddlGrade) {
                console.error("❌ Grade dropdown not found: #cphbody_ddlgrade");
                // FIXED: Grade dropdown not found was a dead-end — now auto-skip
                if (sessionStorage.getItem('mias_auto_running') === 'true') {
                    autoSkipReport('Grade dropdown not found');
                }
                return;
            }

            if (analysisHasError) {
                console.error(`Analysis failed: ${errorMessage}. Setting grade to default for manual review.`);
                ddlGrade.value = "-Select-";
                if (sessionStorage.getItem('mias_auto_running') === 'true') {
                    autoSkipReport(errorMessage);
                }
                return;
            }

            if (criticallyHighCount > 0) ddlGrade.value = "Critically High";
            else if (criticallyLowCount > 0) ddlGrade.value = "Critically Low";
            else if (highCount > lowCount) ddlGrade.value = "High";
            else if (lowCount > 0) ddlGrade.value = "Low";
            else ddlGrade.value = "Normal";

            console.log(`⏹️ ASSISTANT CHECK: Final grade set to "${ddlGrade.value}".`);

            // Check if we should execute automated action
            if (!automatedActionTriggered && sessionStorage.getItem('mias_auto_running') === 'true') {
                const finalGrade = ddlGrade.value;
                if (finalGrade === "High" || finalGrade === "Low" || finalGrade === "Normal") {
                    // [NO AUTO-APPROVE BUILD] never clicks Approve; the user approves manually.
                    automatedActionTriggered = true;
                    showOnPagePopup(`✋ Grade set to ${finalGrade}. Check and approve manually.`, document.querySelector("#mdlpopupaction .modal-content"));
                } else if (finalGrade === "Critically High" || finalGrade === "Critically Low") {
                    automatedActionTriggered = true;
                    console.log(`⚠️ Skipping report because grade is "${finalGrade}"`);
                    autoSkipReport(`Critical: ${finalGrade}`);
                }
            }
        } catch (err) {
            // FIXED: Uncaught exceptions were silently killing the chain
            console.error("❌ [MIAS] Uncaught error in performAnalysis:", err);
            if (sessionStorage.getItem('mias_auto_running') === 'true') {
                autoSkipReport(`Exception: ${err.message}`);
            }
        }
    };

    // 2. Start the interval to check for changes and run the analysis.
    modalObserverInterval = setInterval(() => {
        const modalBody = document.querySelector("#mdlpopupaction > div > div > div.modal-body");

        if (!modalBody) {
            clearInterval(modalObserverInterval);
            modalObserverInterval = null;
            return;
        }

        const currentModalContent = modalBody.innerHTML;

        if (currentModalContent !== lastModalContent) {
            console.log("🤖 Change detected in modal content. Re-analyzing...");
            lastModalContent = currentModalContent;
            performAnalysis();
        }
    }, 200);
};

function openNextReport() {
    if (sessionStorage.getItem('mias_auto_running') !== 'true') return;
    window._miasLastActionTime = Date.now();

    // Try to find the table body directly first (faster than waitForElement)
    const tableBody = document.querySelector('#tblpending > tbody');
    if (!tableBody) {
        // Table not found yet — retry with exponential backoff up to 10s
        if (!window._miasOpenRetryCount) window._miasOpenRetryCount = 0;
        window._miasOpenRetryCount++;
        if (window._miasOpenRetryCount > 10) {
            console.error("❌ Table body not found after 10 retries. Stopping.");
            window._miasOpenRetryCount = 0;
            return;
        }
        const delay = Math.min(500 * window._miasOpenRetryCount, 3000);
        console.warn(`⏳ Table body not found. Retry ${window._miasOpenRetryCount}/10 in ${delay}ms...`);
        setTimeout(openNextReport, delay);
        return;
    }
    window._miasOpenRetryCount = 0;

    let nextIdx = parseInt(sessionStorage.getItem('mias_next_row_index') || '0', 10);
    if (isNaN(nextIdx) || nextIdx < 0) nextIdx = 0;

    const rows = Array.from(tableBody.rows);
    if (nextIdx < rows.length) {
        const targetRow = rows[nextIdx];
        const approveButton = targetRow.querySelector('td:nth-child(6) > button');
        if (approveButton) {
            console.log(`🤖 Auto-opening report at row index ${nextIdx}...`);
            previousReportData = null; // Reset to prevent false duplicate detection
            nextRowIndex = nextIdx + 1;
            approveButton.click();
        } else {
            // Skip rows with no approve button (already approved, etc.)
            console.warn(`⚠️ Approve button not found in row index ${nextIdx}. Skipping to next.`);
            sessionStorage.setItem('mias_next_row_index', (nextIdx + 1).toString());
            setTimeout(openNextReport, 300);
        }
    } else {
        console.log("🎉 All reports processed!");
        showOnPagePopup('All reports processed!', document.body);
        sessionStorage.setItem('mias_auto_running', 'false');
        sessionStorage.setItem('mias_next_row_index', '0');
        nextRowIndex = 0;
    }
}


/**
 * ==================================================================================
 * UI AND UTILITY FUNCTIONS
 * ==================================================================================
 */

async function fetchAndDisplayPatientInfo(url) {
    const pidMatch = url.match(/id=(\d+)/);
    const pid = pidMatch ? pidMatch[1] : 'N/A';
    currentPid = pid; // Update global PID for the history check
    console.log("PID detected:", currentPid);

    const handlerUrl = `../Handler/Student.ashx?Page=PATIENTHISTORYFACT&Mode=CASEGETPATIENTDETAILS&Pid=${pid}`;

    try {
        const response = await fetch(handlerUrl);
        if (!response.ok) return;
        const result = await response.json();

        if (result.Table && result.Table.length > 0) {
            const { Age, Gender } = result.Table[0];

            // --- RESTORED: Selector for patient info container ---
            const patientInfoContainer = document.querySelector("#sppatientname");

            if (patientInfoContainer) {
                let detailsSpan = document.getElementById('patient-age-gender-details');
                if (!detailsSpan) {
                    detailsSpan = document.createElement('span');
                    detailsSpan.id = 'patient-age-gender-details';
                    Object.assign(detailsSpan.style, { marginLeft: '20px', fontWeight: 'bold', color: '#8e44ad' });
                    patientInfoContainer.appendChild(detailsSpan);
                }
                detailsSpan.innerText = `(Age: ${Age || 'N/A'} | Gender: ${Gender || 'N/A'})`;

                // --- MOVED: Inject Case Sheet Button NEXT TO DETAILS ---
                if (!document.getElementById('btn-modal-casesheet')) {
                    const btn = document.createElement('button');
                    btn.id = 'btn-modal-casesheet';
                    btn.innerText = "📄 Case Sheet";
                    btn.style.cssText = "margin-left: 15px; background-color: #17a2b8; color: white; border: none; padding: 5px 10px; cursor: pointer; border-radius: 4px; font-weight: bold; font-size: 12px; vertical-align: middle;";

                    btn.onclick = (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const csFetchId = currentPid.length > 6 ? currentPid.slice(-6) : currentPid;
                        const csBaseUrl = '../Casesheet/Casesheetview.aspx';
                        const url = `${csBaseUrl}?id=${csFetchId}&type=all`;
                        showCaseSheetModal(url);
                    };

                    // Append to the span itself or container, after the text
                    detailsSpan.appendChild(btn);
                }
            }
        }
    } catch (error) {
        console.error("Error fetching patient details:", error);
    }
}

function waitForElement(selector, callback, rootNode = document.body, timeoutMs = 15000) {
    const element = rootNode.querySelector(selector);
    if (element) {
        callback(element);
        return;
    }

    // Loop to check for PID header availability
    const checkInterval = setInterval(() => {
        const pidElement = document.querySelector("#sppatientname");
        if (pidElement) {
            clearInterval(checkInterval);
            const url = window.location.href;
            fetchAndDisplayPatientInfo(url);
        }
    }, 500);

    let settled = false;
    const observer = new MutationObserver((mutations, obs) => {
        if (settled) return;
        const foundElement = rootNode.querySelector(selector);
        if (foundElement) {
            settled = true;
            obs.disconnect();
            clearInterval(checkInterval);
            clearTimeout(fallbackTimeout);
            callback(foundElement);
        }

        // Also trigger if the header PID span appears
        if (document.querySelector("#sppatientname")) {
            const url = window.location.href;
            fetchAndDisplayPatientInfo(url);
        }
    });
    observer.observe(rootNode, { childList: true, subtree: true });

    // FIXED: Timeout so waitForElement doesn't hang forever and stall the chain
    const fallbackTimeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        observer.disconnect();
        clearInterval(checkInterval);
        console.warn(`⚠️ waitForElement timed out after ${timeoutMs}ms for: ${selector}`);
        // If auto-running, try to recover by opening next report
        if (sessionStorage.getItem('mias_auto_running') === 'true') {
            console.log("🔄 Timeout recovery: attempting to open next report...");
            let currentIdx = parseInt(sessionStorage.getItem('mias_next_row_index') || '0', 10);
            sessionStorage.setItem('mias_next_row_index', (currentIdx + 1).toString());
            openNextReport();
        }
    }, timeoutMs);
}

function showOnPagePopup(message, targetElement) {
    if (!targetElement) return;
    const popup = document.createElement('div');
    popup.textContent = message;
    Object.assign(popup.style, {
        position: 'absolute',
        backgroundColor: 'rgba(40, 40, 40, 0.9)',
        color: 'white',
        padding: '8px 16px',
        borderRadius: '5px',
        zIndex: '10002',
        fontSize: '14px',
        fontWeight: 'bold',
        boxShadow: '0 2px 10px rgba(0,0,0,0.2)',
        transition: 'opacity 0.3s ease-in-out, transform 0.3s ease-in-out',
        opacity: '0',
        transform: 'translateY(10px)',
        pointerEvents: 'none'
    });
    document.body.appendChild(popup);
    const rect = targetElement.getBoundingClientRect();
    popup.style.left = `${rect.left + window.scrollX}px`;
    popup.style.top = `${rect.top + window.scrollY - popup.offsetHeight - 10}px`;

    setTimeout(() => {
        popup.style.opacity = '1';
        popup.style.transform = 'translateY(0)';
    }, 10);

    setTimeout(() => {
        popup.style.opacity = '0';
        popup.style.transform = 'translateY(10px)';
        setTimeout(() => popup.parentNode?.removeChild(popup), 300);
    }, 2500);
}

function showCaseSheetModal(url) {
    let modal = document.getElementById('custom-casesheet-modal');
    if (modal) {
        modal.remove();

        // Restore Action Modal
        const actionModalContent = document.querySelector("#mdlpopupaction > div > div");
        if (actionModalContent) {
            actionModalContent.style.width = '';
            actionModalContent.style.position = '';
            actionModalContent.style.left = '';
            actionModalContent.style.margin = '';
            actionModalContent.style.transition = '';
        }
    }

    // Shrink the EXISTING Action Modal Content to 60% width and push to LEFT
    const actionModalContent = document.querySelector("#mdlpopupaction > div > div");
    if (actionModalContent) {
        actionModalContent.style.width = '60%';
        actionModalContent.style.position = 'absolute';
        actionModalContent.style.left = '0';
        actionModalContent.style.margin = '0'; // Override bootstrap/default margins
        actionModalContent.style.transition = 'width 0.3s ease';
    } else {
        console.warn("Could not find #mdlpopupaction > div > div to contract.");
    }

    modal = document.createElement('div');
    modal.id = 'custom-casesheet-modal';
    Object.assign(modal.style, {
        position: 'fixed',
        top: '0',
        right: '0', // Anchor to RIGHT
        width: '40%', // Take up remaining 40%
        height: '100vh',
        backgroundColor: 'white',
        zIndex: '10000',
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '-4px 0 6px rgba(0,0,0,0.1)', // Shadow to the LEFT
        borderLeft: '1px solid #ddd' // Border on the LEFT
    });

    const header = document.createElement('div');
    Object.assign(header.style, {
        padding: '10px 15px',
        borderBottom: '1px solid #ddd',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        backgroundColor: '#f8f9fa'
    });
    header.innerHTML = '<strong style="font-size:16px;">Case Sheet Details</strong>';

    const closeBtn = document.createElement('button');
    closeBtn.innerText = '✕';
    Object.assign(closeBtn.style, {
        border: 'none', background: 'none', fontSize: '20px', cursor: 'pointer', fontWeight: 'bold'
    });

    closeBtn.onclick = () => {
        modal.remove();
        // Restore Action Modal on Close
        if (actionModalContent) {
            actionModalContent.style.width = '';
            actionModalContent.style.position = '';
            actionModalContent.style.left = ''; // Reset left alignment
            actionModalContent.style.margin = '';
            actionModalContent.style.transition = '';
        }
    };

    header.appendChild(closeBtn);

    const iframe = document.createElement('iframe');
    iframe.src = url;
    Object.assign(iframe.style, {
        width: '100%',
        flex: '1',
        border: 'none'
    });

    iframe.onload = () => {
        try {
            const doc = iframe.contentDocument || iframe.contentWindow.document;
            setTimeout(() => {
                const target = doc.querySelector('#dvmainbarsub > div > div.widget.wgreen > div.widget-content > div > div > ul > li.active > a');
                if (target) {
                    console.log("🤖 Auto-clicking target tab in iframe...");
                    target.click();
                } else {
                    console.log("⚠️ Target tab not found in iframe.");
                }
            }, 1000); // Short delay to ensure DOM readiness
        } catch (e) {
            console.warn("⚠️ Cannot access iframe content (likely cross-origin):", e);
        }
    };

    modal.appendChild(header);
    modal.appendChild(iframe);

    document.body.appendChild(modal);
    header.title = 'Drag to move panel';
    _miasMakeDraggable(modal, { handle: header, storageKey: 'mias_pos_casesheet' });
}

function addFetchCreatinineButton(pid) {
    const patientInfoContainer = document.getElementById('patient-age-gender-details');
    if (patientInfoContainer && !document.getElementById('btn-fetch-creatinine')) {
        const btn = document.createElement('button');
        btn.id = 'btn-fetch-creatinine';
        btn.innerText = "🔍 Fetch Creatinine";
        btn.style.cssText = "margin-left: 10px; background-color: #ffc107; color: black; border: none; padding: 5px 10px; cursor: pointer; border-radius: 4px; font-weight: bold; font-size: 12px; vertical-align: middle;";

        btn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const url = `../Casesheet/Casesheetview.aspx?id=${pid}`;
            fetchHistoricParameters(url, { "CREATININE": null }).then(results => {
                if (results.CREATININE) {
                    showOnPagePopup(`Historic Creatinine: ${results.CREATININE.value} (${results.CREATININE.date})`, btn);
                } else {
                    showOnPagePopup("Creatinine not found in history.", btn);
                }
            });
        };

        patientInfoContainer.appendChild(btn);
    }
}


/**
 * ==================================================================================
 * DRAG-TO-MOVE HELPER — makes floating buttons/panels/modals smoothly movable
 * ==================================================================================
 */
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

function addReferenceValuesButton() {
    if (document.getElementById('btn-show-references')) return;

    const btn = document.createElement('button');
    btn.id = 'btn-show-references';
    btn.innerText = "📋 Reference Values";
    btn.title = "View Reference Values (drag to move)";
    Object.assign(btn.style, {
        position: 'fixed',
        top: '10px',
        left: '10px',
        zIndex: '10003',
        backgroundColor: '#007bff',
        color: 'white',
        border: 'none',
        padding: '8px 12px',
        borderRadius: '5px',
        boxShadow: '0 2px 5px rgba(0,0,0,0.3)',
        cursor: 'pointer',
        fontWeight: 'bold',
        fontSize: '13px'
    });

    btn.onclick = (e) => {
        e.preventDefault();
        showReferenceValuesModal();
    };

    document.body.appendChild(btn);
    _miasMakeDraggable(btn, { storageKey: 'mias_pos_ref_btn' });
}

function showReferenceValuesModal() {
    let modal = document.getElementById('reference-values-modal');
    if (modal) {
        modal.style.display = 'flex';
        return;
    }

    modal = document.createElement('div');
    modal.id = 'reference-values-modal';
    Object.assign(modal.style, {
        position: 'fixed',
        top: '0',
        left: '0',
        width: '100%',
        height: '100%',
        backgroundColor: 'rgba(0, 0, 0, 0.7)',
        zIndex: '10004',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        backdropFilter: 'blur(3px)'
    });

    const content = document.createElement('div');
    Object.assign(content.style, {
        backgroundColor: 'white',
        width: '90%',
        maxWidth: '1200px',
        height: '85%',
        borderRadius: '8px',
        boxShadow: '0 4px 15px rgba(0,0,0,0.2)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden'
    });

    // Header
    const header = document.createElement('div');
    Object.assign(header.style, {
        padding: '15px 20px',
        borderBottom: '1px solid #ddd',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        backgroundColor: '#f1f1f1'
    });
    header.innerHTML = '<h3 style="margin:0; font-size: 18px; color: #333;">Test Reference Values</h3>';

    const closeBtn = document.createElement('button');
    closeBtn.innerText = '✕';
    Object.assign(closeBtn.style, {
        border: 'none', background: 'none', fontSize: '24px', cursor: 'pointer', color: '#555'
    });
    closeBtn.onclick = () => modal.style.display = 'none';
    header.appendChild(closeBtn);

    // Filter/Search
    const searchContainer = document.createElement('div');
    Object.assign(searchContainer.style, { padding: '10px 20px', backgroundColor: '#fafafa', borderBottom: '1px solid #eee' });
    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.placeholder = 'Search Test Name...';
    Object.assign(searchInput.style, { width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid #ccc' });
    searchContainer.appendChild(searchInput);

    // Table Container
    const tableContainer = document.createElement('div');
    Object.assign(tableContainer.style, {
        flex: '1',
        overflowY: 'auto',
        padding: '20px'
    });

    const table = document.createElement('table');
    Object.assign(table.style, { width: '100%', borderCollapse: 'collapse', fontSize: '13px' });

    // Table Header
    const thead = document.createElement('thead');
    thead.innerHTML = `
        <tr style="background-color: #007bff; color: white; text-align: left;">
            <th style="padding: 10px; border: 1px solid #ddd; width: 22%;">Test Name</th>
            <th style="padding: 10px; border: 1px solid #ddd; width: 42%;">Normal Range</th>
            <th style="padding: 10px; border: 1px solid #ddd; width: 10%;">Units</th>
            <th style="padding: 10px; border: 1px solid #ddd; width: 26%;">Critical Alert (NABL scope)</th>
        </tr>
    `;
    table.appendChild(thead);

    const tbody = document.createElement('tbody');

    if (typeof displayReferenceRanges === 'undefined') {
        tbody.innerHTML = '<tr><td colspan="4" style="padding:20px; text-align:center; color:red;">Error: Reference data not found.</td></tr>';
    } else {
        const renderTable = (filter = '') => {
            // console.log(`🔍 Searching references for: "${filter}"`);
            tbody.innerHTML = '';
            let count = 0;
            const entries = Object.entries(displayReferenceRanges);
            // console.log(`📊 Total reference entries available: ${entries.length}`);

            entries.forEach(([testName, data]) => {
                if (filter && !testName.toLowerCase().includes(filter.toLowerCase())) return;

                // Limit results if too many to prevent lag (e.g. initial load)
                if (count > 500) return;

                const tr = document.createElement('tr');
                tr.style.cssText = 'border-bottom: 1px solid #eee;';
                tr.innerHTML = `
                    <td style="padding: 10px; border: 1px solid #ddd; font-weight: bold; color: #333;">${testName}${data.scope ? '' : ' <span style="font-size:10px;color:#888;font-weight:normal;">(non-scope)</span>'}</td>
                    <td style="padding: 10px; border: 1px solid #ddd; line-height: 1.5;">${data.range || '-'}</td>
                    <td style="padding: 10px; border: 1px solid #ddd; color: #555;">${data.unit || '-'}</td>
                    <td style="padding: 10px; border: 1px solid #ddd; color: #b02a37; font-weight: 600;">${data.critical || '-'}</td>
                `;
                tbody.appendChild(tr);
                count++;
            });
            if (count === 0) {
                tbody.innerHTML = '<tr><td colspan="4" style="padding:20px; text-align:center; color:#777;">No matches found.</td></tr>';
            }
        };

        renderTable(); // Initial Render
        searchInput.addEventListener('input', (e) => renderTable(e.target.value));
    }

    table.appendChild(tbody);
    tableContainer.appendChild(table);

    // Close on backdrop click (for this specific modal)
    modal.onclick = (e) => {
        if (e.target === modal) modal.style.display = 'none';
    };

    content.appendChild(header);
    content.appendChild(searchContainer);
    content.appendChild(tableContainer);
    modal.appendChild(content);
    document.body.appendChild(modal);
    header.title = 'Drag to move window';
    _miasMakeDraggable(content, { handle: header, useTransform: true });
}

// ==================================================================================
// SCRIPT EXECUTION START
// ==================================================================================


// Initial count of rows on page load

// Initial count of rows on page load
countAndSend();

// Init reference button
addReferenceValuesButton();
addFloatingConsoleButton();
// addAutoApproveToggleButton(); // removed in no-auto-approve build

// New: Close Patient Modal on Backdrop Click
document.addEventListener('click', (event) => {
    const modal = document.getElementById('mdlpopupaction');
    if (modal && modal.style.display !== 'none') {
        const modalContent = modal.querySelector('.modal-content') || modal.querySelector('.modal-dialog');

        // If clicking the backdrop
        if (event.target === modal || (modalContent && !modalContent.contains(event.target))) {
            console.log("🖱️ Backdrop click detected on Patient Modal.");

            // Try closing via user-provided selector first
            const customCloseBtn = document.querySelector('#custom-casesheet-modal > div > button');
            if (customCloseBtn) {
                console.log("Found custom close button, clicking it.");
                customCloseBtn.click();
            } else {
                // Fallback to standard close buttons
                const closeBtn = modal.querySelector('.modal-header .close') || modal.querySelector('.close');
                if (closeBtn) {
                    closeBtn.click();
                } else {
                    if (typeof $ !== 'undefined' && $(modal).modal) {
                        $(modal).modal('hide');
                    } else {
                        modal.style.display = 'none';
                    }
                }
            }
        }
    }
});

function addFloatingConsoleButton() {
    if (document.getElementById('btn-inject-console')) return;

    const btn = document.createElement('button');
    btn.id = 'btn-inject-console';
    btn.innerText = "💉 Suppress Script";
    Object.assign(btn.style, {
        position: 'fixed',
        bottom: '10px',
        right: '10px',
        zIndex: '10005',
        backgroundColor: '#dc3545',
        color: 'white',
        border: 'none',
        padding: '8px 12px',
        borderRadius: '50px',
        boxShadow: '0 2px 5px rgba(0,0,0,0.3)',
        cursor: 'pointer',
        fontWeight: 'bold',
        fontSize: '12px',
        opacity: '0.8',
        transition: 'opacity 0.3s'
    });

    btn.onmouseover = () => btn.style.opacity = '1';
    btn.onmouseout = () => btn.style.opacity = '0.8';

    btn.onclick = (e) => {
        e.preventDefault();

        // Use external file to avoid CSP 'unsafe-inline' errors
        const script = document.createElement('script');
        script.src = chrome.runtime.getURL('inject_console.js');
        script.onload = function () {
            this.remove(); // Clean up script tag after execution
            console.log("✅ Console popup overrides injected successfully via external file.");
        };
        (document.head || document.documentElement).appendChild(script);

        // Visual feedback
        const originalText = btn.innerText;
        btn.innerText = "✅ Injected!";
        btn.style.backgroundColor = '#28a745';
        setTimeout(() => {
            btn.innerText = originalText;
            btn.style.backgroundColor = '#dc3545';
        }, 2000);
    };

    document.body.appendChild(btn);
    btn.title = "Suppress console popups (drag to move)";
    _miasMakeDraggable(btn, { storageKey: 'mias_pos_console_btn' });
}

function addAutoApproveToggleButton() {
    if (document.getElementById('btn-auto-approve-toggle')) return;

    const btn = document.createElement('button');
    btn.id = 'btn-auto-approve-toggle';
    
    function updateBtnState() {
        const isAuto = sessionStorage.getItem('mias_auto_running') === 'true';
        if (isAuto) {
            btn.innerHTML = "⏹️ Stop Auto Approve";
            btn.style.backgroundColor = '#dc3545';
        } else {
            btn.innerHTML = "▶️ Start Auto Approve";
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
            showOnPagePopup('🤖 Auto-run STOPPED', document.body);
            console.log("⏹️ Auto-run stopped by floating button.");
        } else {
            sessionStorage.setItem('mias_auto_running', 'false'); // assistant build
            let currentIdx = parseInt(sessionStorage.getItem('mias_next_row_index') || '0', 10);
            if (isNaN(currentIdx)) currentIdx = 0;
            sessionStorage.setItem('mias_next_row_index', currentIdx.toString());
            console.log("▶️ Auto-run started by floating button.");
            if (typeof openNextReport === 'function') openNextReport();
        }
        updateBtnState();
    };

    document.body.appendChild(btn);
    _miasMakeDraggable(btn, { storageKey: 'mias_pos_auto_toggle' });
    setInterval(updateBtnState, 1000);
}

// --- SHORTCUTS ---
document.addEventListener('keydown', (event) => {
    if (event.target.matches('input, textarea, [contenteditable]')) {
        return;
    }

    const modal = document.querySelector('#mdlpopupaction');
    const isModalOpen = modal && modal.style.display !== 'none';
    const key = event.key.toLowerCase();

    if (isModalOpen) {
        if (key === ' ') {
            event.preventDefault();
            const approveBtn = document.querySelector('#cphbody_btnapprove');
            if (approveBtn) approveBtn.click();
        } else if (key === 'c') {
            event.preventDefault();
            const closeButton = modal.querySelector('.modal-header .close');
            if (closeButton) closeButton.click();
        }
    }
    else {
        if (key === 'n') {
            event.preventDefault();
            sessionStorage.setItem('mias_auto_running', 'false'); // assistant build: one step only
            let currentIdx = parseInt(sessionStorage.getItem('mias_next_row_index') || '0', 10);
            if (isNaN(currentIdx)) currentIdx = 0;
            sessionStorage.setItem('mias_next_row_index', currentIdx.toString());
            openNextReport();
        } else if (key === 's') {
            event.preventDefault();
            sessionStorage.setItem('mias_auto_running', 'false');
            showOnPagePopup('🤖 Auto-run STOPPED', document.body);
            console.log("⏹️ Auto-run stopped by user keypress.");
        } else if (key === 'r') {
            event.preventDefault();
            nextRowIndex = 0;
            sessionStorage.setItem('mias_next_row_index', '0');
            showOnPagePopup('Counter Reset to Row 1', document.body);
        }
    }
});


// Observe the table for changes (throttled to avoid spamming updates)
const tableNode = document.querySelector('#tblpending');
if (tableNode) {
    let _tblTimer = null;
    const observer = new MutationObserver(() => {
        if (_tblTimer) return;
        _tblTimer = setTimeout(() => {
            _tblTimer = null;
            countAndSend();
            const tb = tableNode.querySelector('tbody');
            if (tb && nextRowIndex > 0 && nextRowIndex >= tb.rows.length) {
                nextRowIndex--;
            }
        }, 250);
    });
    observer.observe(tableNode, { childList: true, subtree: true });
}



function initDynDiagnosis() {
    console.log("🚀 Initializing DynDiagnosis Assistant... Current URL:", window.location.href);

    // 1. Inject the floating comments box once
    addApproveCommentsDropdown();

    // 2. Throttled observer for the dynamic detail view and buttons
    let _dynDiagTimer = null;
    const checkDynDiag = () => {
        if (document.getElementById('btn-fetch-diagnosis-params')) return;
        const detailTitle = Array.from(document.querySelectorAll('h3, h4, h5, b, strong, span, div'))
            .find(el => !el.children.length && el.textContent && /Diagnosis\s*:/i.test(el.textContent) && el.textContent.trim().length < 150)
            || Array.from(document.querySelectorAll('h3, h4, h5, b, strong'))
                .find(el => el.textContent && /Diagnosis\s*:/i.test(el.textContent) && el.textContent.trim().length < 150);

        if (detailTitle && !document.getElementById('btn-fetch-diagnosis-params')) {
            console.log("🎯 Diagnosis Detail View detected by vHealth Assistant.");
            injectDynDiagnosisUI(detailTitle);
        }
    };
    const observer = new MutationObserver(() => {
        if (_dynDiagTimer || document.getElementById('btn-fetch-diagnosis-params')) return;
        _dynDiagTimer = setTimeout(() => { _dynDiagTimer = null; checkDynDiag(); }, 300);
    });

    observer.observe(document.body, { childList: true, subtree: true });
    checkDynDiag();
}

function addApproveCommentsDropdown() {
    if (document.getElementById('mias-floating-approve-dropdown')) return;

    console.log("📝 Injecting Floating Approval Comments Dropdown...");

    const container = document.createElement('div');
    container.id = 'mias-floating-approve-dropdown';
    // Fixed position above the "Suppress Script" button
    container.style.cssText = "position: fixed; bottom: 80px; right: 10px; z-index: 10005; background: white; padding: 10px; border-radius: 8px; box-shadow: 0 4px 10px rgba(0,0,0,0.2); border: 2px solid #17a2b8; display: flex; flex-direction: column; gap: 5px;";

    const label = document.createElement('span');
    label.innerText = "📋 Quick Approve Comments";
    label.style.fontWeight = "bold";
    label.style.fontSize = "13px";
    label.style.color = "#17a2b8";

    const select = document.createElement('select');
    select.className = 'form-control';
    select.style.cssText = "width: 250px; cursor: pointer; border: 1px solid #ccc; font-size: 12px; padding: 4px;";

    const comments = [
        { text: "-- Select a Comment --", value: "" },
        { text: "✅ Interpretation is correct", value: "The biochemistry values are correctly interpreted and medically accurate." },
        { text: "✅ Perfect correlation", value: "Perfect correlation with clinical findings. Well done." },
        { text: "⚠️ Error in Potassium", value: "There is an error in interpreting Potassium values. Please review the reference ranges." },
        { text: "⚠️ History missing", value: "The interpretation fails to correlate the current findings with the patient's historical lab data." },
        { text: "⚠️ Ref range mismatch", value: "Reference ranges were not properly considered in this biochemistry interpretation review." },
        { text: "⚠️ Critical values missed", value: "Critical values were identified in the report but were not properly highlighted in your interpretation." },
        { text: "❌ Incorrect interpretation", value: "The interpretation provided is medically incorrect for the current biochemistry report. Please re-evaluate." },
        { text: "❌ Clinical mismatch", value: "The patient's reported clinical condition and these lab values do not match the interpretation provided." }
    ];

    comments.forEach(c => {
        const opt = document.createElement('option');
        opt.value = c.value;
        opt.text = c.text;
        select.appendChild(opt);
    });

    select.onchange = () => {
        if (select.value) {
            const textarea = document.getElementById('cphbody_txtapprovecontent');
            if (textarea) {
                const currentVal = textarea.value.trim();
                if (currentVal) {
                    textarea.value = currentVal + "\n" + select.value;
                } else {
                    textarea.value = select.value;
                }

                // Trigger input event for any reactive logic on the page
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
                textarea.dispatchEvent(new Event('change', { bubbles: true }));

                // Flash effect to confirm injection
                const originalBg = textarea.style.backgroundColor;
                textarea.style.backgroundColor = "#d4edda"; // Light green
                setTimeout(() => {
                    textarea.style.backgroundColor = originalBg;
                }, 500);

            } else {
                alert("Please wait for the page to fully load the approval form.");
            }
            select.value = ""; // Reset dropdown
        }
    };

    container.appendChild(label);
    container.appendChild(select);

    // Attach directly to body so it floats and can be moved!
    document.body.appendChild(container);
    label.title = 'Drag to move';
    _miasMakeDraggable(container, { handle: label, storageKey: 'mias_pos_comments_box' });
}

// --- REACTIVE PID EXTRACTION ---
const getPID = () => {
    // 1. EXACT SELECTOR: The PID is always the 3rd span inside .col-md-6 in the header
    const exactSelectors = [
        '#pagemainheader > div > div > div.col-md-6 > span:nth-child(3)',
        '.normalalertheader > div > div.col-md-6 > span:nth-child(3)',
        '.normalalertheader .col-md-6 > span:nth-child(3)',
        '#pagemainheader .col-md-6 > span:nth-child(3)'
    ];
    for (const sel of exactSelectors) {
        const pidSpan = document.querySelector(sel);
        if (pidSpan) {
            const txt = (pidSpan.textContent || '').trim().replace(/\s/g, '');
            if (/^\d+$/.test(txt) && txt.length >= 6) {
                return txt;
            }
        }
    }

    // 2. Broader scan: find ANY 12-digit number in header spans
    const spans = Array.from(document.querySelectorAll('.col-md-6 span, #pagemainheader span, .normalalertheader span'));
    for (const span of spans) {
        const txt = (span.textContent || '').trim().replace(/\s/g, '');
        if (txt.length === 12 && /^\d{12}$/.test(txt)) {
            return txt;
        }
    }

    // 3. Try hidden fields
    const pidFieldIds = ['cphbody_hdnpatientid', 'hdnpatientid', 'hdnpid', 'ctl00_cphbody_hdnpatientid'];
    for (const id of pidFieldIds) {
        const el = document.getElementById(id);
        if (el && el.value && el.value !== "0") {
            return el.value;
        }
    }

    // 4. Fallback: Any numeric span that isn't a phone number (excluding summary box)
    const match = (document.body.textContent || '').replace(/🆔 PID: \d+/g, '').match(/PID\s*[:\-]\s*(\d+)/i);
    if (match) return match[1];

    return null;
};

function injectDynDiagnosisUI(anchor) {
    const container = anchor.parentElement;
    if (!container) return;

    let pid = getPID();

    // If PID not found yet, it might be loading via AJAX (common in MIAS)
    if (!pid) {
        console.log("⏳ PID not found yet, waiting for AJAX population...");
        let _pidTimer = null;
        const pidObserver = new MutationObserver(() => {
            if (_pidTimer) return;
            _pidTimer = setTimeout(() => {
                _pidTimer = null;
                const newPid = getPID();
                if (newPid) {
                    pidObserver.disconnect();
                    injectDynDiagnosisUI(anchor); // Re-run now that we have PID
                }
            }, 250);
        });
        pidObserver.observe(document.body, { childList: true, subtree: true });
        return;
    }

    console.log(`🩺 Diagnosis Assistant active for PID: ${pid}`);

    const btn = document.createElement('button');
    btn.id = 'btn-fetch-diagnosis-params';
    btn.innerText = "🔍 Fetch Parameters";
    btn.style.cssText = "margin-left: 15px; background-color: #ffc107; color: black; border: none; padding: 8px 15px; cursor: pointer; border-radius: 4px; font-weight: bold; font-size: 14px; vertical-align: middle; box-shadow: 0 2px 4px rgba(0,0,0,0.2);";

    const btnOpen = document.createElement('button');
    btnOpen.id = 'btn-open-casesheet';
    btnOpen.innerText = "📂 Open Case Sheet";
    btnOpen.style.cssText = "margin-left: 10px; background-color: #17a2b8; color: white; border: none; padding: 8px 15px; cursor: pointer; border-radius: 4px; font-weight: bold; font-size: 14px; vertical-align: middle; box-shadow: 0 2px 4px rgba(0,0,0,0.2);";


    btnOpen.onclick = async (e) => {
        e.preventDefault();

        // 1. If the exact correct URL is already printed on the screen, grab it and open it!
        const summaryDiv = document.getElementById('mias-live-summary');
        if (summaryDiv) {
            const text = summaryDiv.innerText;
            const match = text.match(/Source:\s*(https?:\/\/[^\s\n]+)/);
            if (match && match[1]) {
                const finalUrl = match[1].replace('/Faculty/', '/Casesheet/');
                console.log("🚀 Opening perfectly extracted URL directly from screen:", finalUrl);
                window.open(finalUrl, '_blank');
                return;
            }
        }

        // 2. Fallback: perform the search process
        showOnPagePopup("Searching & Opening...", btnOpen);
        await fetchHistoricParametersUI(pid, {}, [], null, false); // background=false
    };

    btn.onclick = async (e) => {
        e.preventDefault();
        showOnPagePopup("Scanning Page...", btn);

        const pageText = document.body.innerText;
        const potentialParams = [
            // --- CARDIAC MARKERS ---
            { text: "Troponin I", key: "TROP-I", label: "TROPONIN", rowMatch: ["Cardiac Markers"] },
            { text: "CK-MB", key: "CKMB", label: "CK-MB", rowMatch: ["Cardiac Markers"] },
            { text: "NT PRO BNP", key: "NT PRO BNP", label: "NT PRO BNP" },
            // --- LIVER FUNCTION TEST (LFT) ---
            { text: "Bilirubin", key: "Total Bilirubin", label: "Total Bilirubin", rowMatch: ["Bilirubin Total", "Total Bilirubin", "S. Bilirubin Total"] },
            { text: "Bilirubin", key: "Direct Bilirubin", label: "Direct Bilirubin", rowMatch: ["Bilirubin Direct", "Direct Bilirubin", "S. Bilirubin Direct"] },
            { text: "Bilirubin", key: "Total Protein", label: "Total Protein", rowMatch: ["Total Protein", "S. Protein"] },
            { text: "Bilirubin", key: "AST", label: "AST", rowMatch: ["AST", "SGOT", "Aspartate Aminotransferase"] },
            { text: "Bilirubin", key: "ALTV", label: "ALTV", rowMatch: ["ALTV", "SGPT", "ALT", "Alanine Aminotransferase"] },
            { text: "Bilirubin", key: "ALKP", label: "ALKP", rowMatch: ["ALKP", "ALP", "Alkaline Phosphatase"] },
            { text: "Bilirubin", key: "Albumin", label: "Albumin", rowMatch: ["S. Albumin", "Albumin"] },
            { text: "Bilirubin", key: "Gamma-glutamy Transferase (GGT)", label: "GGT", rowMatch: ["GGT", "Gamma GT", "Gamma-glutamyl"] },
            // --- RENAL FUNCTION TEST (RFT) ---
            { text: "Urea", key: "Urea", label: "Urea", rowMatch: ["Blood Urea", "S. Urea"] },
            { text: "Creatinine", key: "Creatinine", label: "Creatinine", rowMatch: ["Serum Creatinine", "S. Creatinine"] },
            { text: "Uric Acid", key: "Uric acid", label: "Uric Acid", rowMatch: ["S. Uric Acid"] },
            // --- LIPID PROFILE ---
            { text: "Cholesterol", key: "Cholesterol (Total)", label: "Cholesterol", rowMatch: ["S. Cholesterol", "Cholesterol (Total)"] },
            { text: "Triglycerides", key: "Triglycerides", label: "Triglycerides", rowMatch: ["S. Triglycerides", "TGL"] },
            { text: "HDL", key: "HDL Cholesterol (Direct)", label: "HDL", rowMatch: ["HDL Cholesterol", "S. HDL"] },
            { text: "LDL", key: "LDL Cholesterol (Direct)", label: "LDL", rowMatch: ["LDL Cholesterol", "S. LDL"] },
            { text: "VLDL", key: "VLDL Cholesterol", label: "VLDL", rowMatch: ["VLDL Cholesterol", "S. VLDL"] },
            { text: "Cholesterol /HDL Ratio", key: "Total Cholesterol /HDL Ratio", label: "TC/HDL Ratio", rowMatch: ["Lipid Profile"] },
            // --- ELECTROLYTES ---
            { text: "Sodium", key: "Serum Sodium", label: "Sodium", rowMatch: ["Electrolytes"] },
            { text: "Potassium", key: "Serum Potassium", label: "Potassium", rowMatch: ["Electrolytes"] },
            { text: "Chloride", key: "Serum Chloride", label: "Chloride", rowMatch: ["Electrolytes"] },
            { text: "Bicarbonate", key: "Serum Bi-carbonate", label: "Bicarbonate", rowMatch: ["Electrolytes", "Bi-carbonate", "Bicarbonate"] },
            // --- DIABETES / SUGAR ---
            { text: "HbA1c", key: "Glyco Hb (HBA1C)", label: "HbA1c", rowMatch: ["HBA1C", "Glyco Hb"] },
            { text: "Random Blood Sugar", key: "RBS - Random Blood Sugar", label: "RBS", rowMatch: ["RBS", "Random Blood Sugar"] },
            { text: "Fasting Blood Sugar", key: "FBS - Fasting Blood Sugar", label: "FBS", rowMatch: ["FBS", "Fasting Blood Sugar"] },
            { text: "Post Prandial", key: "PPBS - Post Prandial Blood Sugar", label: "PPBS", rowMatch: ["PPBS", "Post Prandial"] },
            // --- MINERALS ---
            { text: "Serum Calcium", key: "Serum Calcium", label: "Calcium" },
            { text: "Serum Magnesium", key: "Serum Magnesium", label: "Magnesium" },
            { text: "Serum Phosphorous", key: "Serum Phosphorous", label: "Phosphorous", rowMatch: ["Phosphorus"] },
            // --- THYROID FUNCTION ---
            { text: "T3", key: "(F-T3) FREE TRIIODOTHYRONINE", label: "FT3", rowMatch: ["FREE TRIIODOTHYRONINE", "F-T3", "Free T3", "Free Triiodothyronine"] },
            { text: "T4", key: "(F-T4) FREE THYROXINE", label: "FT4", rowMatch: ["FREE THYROXINE", "F-T4", "Free T4", "Free Thyroxine"] },
            { text: "TSH", key: "(TSH)THYROID STIMULATING", label: "TSH", rowMatch: ["THYROID STIMULATING", "TSH", "Thyroid Stimulating Hormone"] },
            // --- PANCREATIC / LIVER ENZYMES ---
            { text: "Amylase", key: "Amylase", label: "Amylase" },
            { text: "Lipase", key: "Lipase", label: "Lipase" },
            { text: "Ammonia", key: "Ammonia", label: "Ammonia", rowMatch: ["Ammonia"] },
            // --- IRON PROFILE ---
            { text: "Serum Iron", key: "Serum Iron", label: "Iron", rowMatch: ["Iron Profile"] },
            { text: "TIBC", key: "TIBC", label: "TIBC", rowMatch: ["Iron Profile"] },
            { text: "Ferritin", key: "Ferritin", label: "Ferritin", rowMatch: ["Iron Profile"] },
            // --- VITAMINS ---
            { text: "Vitamin B12", key: "VITAMIN B12", label: "Vitamin B12" },
            // --- CORTISOL ---
            { text: "Cortisol", key: "Cortisol (Morning)", label: "Cortisol", rowMatch: ["Cortisol"] },
            // --- URINE BIOCHEMISTRY ---
            { text: "Urine Protein", key: "URINE PROTEIN", label: "Urine Protein" },
            { text: "Urine Creatinine", key: "URINE CREATININE", label: "Urine Creatinine" },
            { text: "Protein Creatinine Ratio", key: "URINE PROTEIN CREATININE RATIO", label: "UPCR" },
            // --- GLUCOSE TOLERANCE ---
            { text: "Glucose Tolerance", key: "GTT", label: "GTT", rowMatch: ["Glucose Tolerance"] },
            // --- TUMOR MARKERS ---
            { text: "Tumor Marker", key: "CA 125", label: "CA 125", rowMatch: ["Tumor Marker", "CA-125", "CA 125"] },
            { text: "Tumor Marker", key: "CA 19.9", label: "CA 19.9", rowMatch: ["Tumor Marker", "CA-19.9", "CA19.9", "CA 19-9"] },
            { text: "Tumor Marker", key: "CEA", label: "CEA", rowMatch: ["Tumor Marker", "Carcinoembryonic Antigen", "CEA"] },
            { text: "Tumor Marker", key: "PSA", label: "PSA", rowMatch: ["Tumor Marker", "Prostate Specific Antigen", "PSA"] },
            // --- HORMONES & ADDITIONAL PARAMETERS ---
            { text: "PTH", key: "PTH", label: "PTH", rowMatch: ["PTH", "Parathyroid Hormone"] },
            { text: "Beta HCG", key: "Beta HCG", label: "Beta HCG", rowMatch: ["Beta HCG", "B-HCG", "Beta-HCG", "Human Chorionic Gonadotropin", "Beta Human Chorionic Gonadotropin"] },
            { text: "AFP", key: "AFP", label: "AFP", rowMatch: ["AFP", "Alpha Fetoprotein", "AFPLH"] },
            { text: "LH", key: "LH", label: "LH", rowMatch: ["LH", "Luteinizing Hormone", "AFPLH"] },
            { text: "FSH", key: "FSH", label: "FSH", rowMatch: ["FSH", "Follicle Stimulating Hormone"] },
            { text: "Prolactin", key: "Prolactin", label: "Prolactin", rowMatch: ["Prolactin"] },
            { text: "Testosterone", key: "TOTAL TESTOSTERONE", label: "Total Testosterone", rowMatch: ["TOTAL TESTOSTERONE", "Testosterone", "Total Testosterone"] },
            { text: "Insulin", key: "FASTING INSULIN", label: "Fasting Insulin", rowMatch: ["FASTING INSULIN", "Insulin Fasting", "Fasting Insulin"] },
            { text: "C-Peptide", key: "C-PEPTIDE", label: "C-Peptide", rowMatch: ["C-PEPTIDE", "C Peptide"] },
            // --- OTHER MARKERS ---
            { text: "Transferrin", key: "Transferrin", label: "Transferrin", rowMatch: ["Transferrin"] },
            { text: "Homocysteine", key: "HOMOCYSTEINE", label: "Homocysteine", rowMatch: ["HOMOCYSTEINE"] },
            { text: "Lithium", key: "LITHIUM", label: "Lithium", rowMatch: ["LITHIUM"] },
            { text: "Folic Acid", key: "FOLIC ACID", label: "Folic Acid", rowMatch: ["FOLIC ACID", "Folate"] },
            { text: "Procalcitonin", key: "Procalcitonin", label: "Procalcitonin", rowMatch: ["Procalcitonin", "PCT"] },
            { text: "CPK Total", key: "CPK TOTAL", label: "CPK Total", rowMatch: ["CPK TOTAL", "Creatine Phosphokinase"] },
            { text: "Lactate", key: "LACTATE", label: "Lactate", rowMatch: ["LACTATE", "Lactic Acid"] },
            { text: "Serum ADA", key: "SERUM ADA", label: "Serum ADA", rowMatch: ["SERUM ADA", "ADA"] }
        ];

        const targetParams = {};
        const paramToLabelMap = {};

        const pageLines = pageText.split('\n');
        for (const line of pageLines) {
            const lineLower = line.trim().toLowerCase();
            if (!lineLower) continue;

            for (const p of potentialParams) {
                if (targetParams.hasOwnProperty(p.key)) continue;
                const identifiers = [p.text, p.key, p.label];
                if (p.rowMatch) identifiers.push(...p.rowMatch);
                const matched = identifiers.some(id => lineLower.includes(id.toLowerCase()));
                if (matched) {
                    targetParams[p.key] = null;
                    paramToLabelMap[p.key] = p.label;
                }
            }
        }

        if (Object.keys(targetParams).length === 0) {
            showOnPagePopup("No recognizable parameters found on page.", btn);
            return;
        }

        showOnPagePopup(`Fetching ${Object.keys(targetParams).length} parameters...`, btn);

        // PID starting with '22' to '26' uses /Faculty/ path, others use /Casesheet/
        const baseUrl = '../Casesheet/Casesheetview.aspx';

        // Use last 6 digits of the 12-digit PID for the fetch link
        const fetchId = pid.length > 6 ? pid.slice(-6) : pid;
        const url = `${baseUrl}?id=${fetchId}&type=all`;
        console.log(`🔗 [MIAS Assistance] PID: ${pid} → Fetch ID: ${fetchId}`);
        console.log(`🔗 [MIAS Assistance] Final Case History Link: ${url}`);

        // Create a dedicated footer for MIAS tools if it doesn't exist
        let footer = document.getElementById('mias-diagnosis-footer');
        if (!footer) {
            footer = document.createElement('div');
            footer.id = 'mias-diagnosis-footer';
            footer.style.cssText = "margin-top: 20px; padding: 15px; border-top: 2px solid #eee; background: #fff; clear: both;";
            container.appendChild(footer);
        }

        // Create a live summary div that updates as each parameter arrives
        let summaryDiv = document.getElementById('mias-live-summary');
        if (!summaryDiv) {
            summaryDiv = document.createElement('div');
            summaryDiv.id = 'mias-live-summary';
            summaryDiv.style.cssText = "background: #f8f9fa; border: 1px solid #ddd; padding: 10px; margin-top: 10px; border-radius: 4px; font-family: monospace; white-space: pre-wrap; font-size: 13px; clear: both;";
            footer.appendChild(summaryDiv);
        }
        const submittedBy = localStorage.getItem('mias_last_submitted_by') || "N/A";
        summaryDiv.innerText = `📊 Fetching Lab Data...\n🆔 PID: ${pid}\n👤 Submitted By: ${submittedBy}\n🔗 Source: ${url}\n`;

        if (!pid || pid === "0") {
            summaryDiv.innerText += "❌ Error: Invalid PID detected. Cannot fetch history.\n";
            showOnPagePopup("Invalid PID", btn);
            return;
        }

        // Helper to format value for a given key
        const formatValue = (key, val) => {
            const fmt = {
                "TROP-I": `${val} ng/mL (Normal Serum Troponin I- 0.034 ng/mL to 0.120 ng/mL).`,
                "CKMB": `${val} ng/mL (Normal Serum CK-MB- less than 3.38 ng/mL)`,
                "NT PRO BNP": `${val} pg/mL (Normal NT PRO BNP- less than 450 pg/mL)`,
                "Total Bilirubin": `${val} mg/dl (Normal: 0.2 - 1.3 mg/dl)`,
                "Direct Bilirubin": `${val} mg/dl (Normal: 0.1 - 0.5 mg/dl)`,
                "Total Protein": `${val} g/dl (Normal: 6 - 8 g/dl)`,
                "AST": `${val} IU/L (Normal: 14 - 36 IU/L)`,
                "ALTV": `${val} IU/L (Normal: 5 - 50 IU/L)`,
                "ALKP": `${val} IU/L (Normal: 38 - 126 IU/L)`,
                "Albumin": `${val} g/dl (Normal: 3.5 - 5 g/dl)`,
                "Gamma-glutamy Transferase (GGT)": `${val} IU/L (Normal: 5 - 55 IU/L)`,
                "Urea": `${val} mg/dl (Normal: 15 - 45 mg/dl)`,
                "Creatinine": `${val} mg/dl (Normal: 0.6 - 1.2 mg/dl)`,
                "Uric acid": `${val} mg/dl (Normal: 3.5 - 7.2 mg/dl)`,
                "Cholesterol (Total)": `${val} mg/dl (Normal: < 200 mg/dl)`,
                "Triglycerides": `${val} mg/dl (Normal: < 150 mg/dl)`,
                "HDL Cholesterol (Direct)": `${val} mg/dl (Normal: 40 - 60 mg/dl)`,
                "LDL Cholesterol (Direct)": `${val} mg/dl (Normal: < 100 mg/dl)`,
                "VLDL Cholesterol": `${val} mg/dl (Normal: 5 - 40 mg/dl)`,
                "Total Cholesterol /HDL Ratio": `${val} (Normal: < 5.0)`,
                "Serum Sodium": `${val} mmol/L (Normal: 135 - 145 mmol/L)`,
                "Serum Potassium": `${val} mmol/L (Normal: 3.5 - 5.1 mmol/L)`,
                "Serum Chloride": `${val} mmol/L (Normal: 98 - 107 mmol/L)`,
                "Serum Bi-carbonate": `${val} mmol/L (Normal: 22 - 29 mmol/L)`,
                "Glyco Hb (HBA1C)": `${val} % (Normal: 4.0 - 5.6 %)`,
                "RBS - Random Blood Sugar": `${val} mg/dl (Normal: 70 - 140 mg/dl)`,
                "FBS - Fasting Blood Sugar": `${val} mg/dl (Normal: 70 - 110 mg/dl)`,
                "PPBS - Post Prandial Blood Sugar": `${val} mg/dl (Normal: < 140 mg/dl)`,
                "Serum Calcium": `${val} mg/dl (Normal: 8.5 - 10.5 mg/dl)`,
                "Serum Magnesium": `${val} mg/dl (Normal: 1.8 - 2.6 mg/dl)`,
                "Serum Phosphorous": `${val} mg/dl (Normal: 2.5 - 4.5 mg/dl)`,
                "(F-T3) FREE TRIIODOTHYRONINE": `${val} pg/mL (Normal: 2.0 - 4.4 pg/mL)`,
                "(F-T4) FREE THYROXINE": `${val} ng/dL (Normal: 0.93 - 1.7 ng/dL)`,
                "(TSH)THYROID STIMULATING": `${val} mIU/L (Normal: 0.27 - 4.2 mIU/L)`,
                "Amylase": `${val} U/L (Normal: 28 - 100 U/L)`,
                "Lipase": `${val} U/L (Normal: 13 - 60 U/L)`,
                "Ammonia": `${val} µmol/L (Normal: 11 - 32 µmol/L)`,
                "Serum Iron": `${val} µg/dL (Normal: 60 - 170 µg/dL)`,
                "TIBC": `${val} µg/dL (Normal: 250 - 370 µg/dL)`,
                "Ferritin": `${val} ng/mL (Normal: 12 - 300 ng/mL)`,
                "VITAMIN B12": `${val} pg/mL (Normal: 211 - 946 pg/mL)`,
                "Cortisol (Morning)": `${val} µg/dL (Normal: 6.2 - 19.4 µg/dL)`,
                "URINE PROTEIN": `${val} mg/dL`,
                "URINE CREATININE": `${val} mg/dL`,
                "URINE PROTEIN CREATININE RATIO": `${val} (Normal: < 0.2)`,
                "GTT": `${val} mg/dl`,
                "CA 125": `${val} U/mL (Normal: < 35 U/mL)`,
                "CA 19.9": `${val} U/mL (Normal: < 37 U/mL)`,
                "CEA": `${val} ng/mL (Normal: < 5.0 ng/mL)`,
                "PSA": `${val} ng/mL (Normal: < 4.0 ng/mL)`,
                "PTH": `${val} pg/mL`,
                "Beta HCG": `${val} mIU/mL`,
                "AFP": `${val} ng/mL`,
                "LH": `${val} mIU/mL`,
                "FSH": `${val} mIU/mL`,
                "Prolactin": `${val} ng/mL`,
                "TOTAL TESTOSTERONE": `${val} ng/dL`,
                "FASTING INSULIN": `${val} µU/mL`,
                "C-PEPTIDE": `${val} ng/mL`,
                "Transferrin": `${val} mg/dL`,
                "HOMOCYSTEINE": `${val} µmol/L`,
                "LITHIUM": `${val} mmol/L`,
                "FOLIC ACID": `${val} ng/mL`,
                "Procalcitonin": `${val} ng/mL`,
                "CPK TOTAL": `${val} U/L`,
                "LACTATE": `${val} mg/dL`,
                "SERUM ADA": `${val} U/L`,
            };
            return fmt[key] || `${val}`;
        };

        // Shared helper to add a MIAS badge next to a label
        const addMiasBadge = (target, badgeText, fillValue, inputField) => {
            if (!target) return;
            let badge = target.querySelector('.mias-lab-badge');
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'mias-lab-badge';
                badge.style.cssText = "margin-left: 8px; background: #28a745; color: white; padding: 2px 8px; border-radius: 10px; font-size: 11px; vertical-align: middle; font-weight: bold; display: inline-block; cursor: pointer;";
                badge.title = "Click to copy value to the field";
                target.appendChild(badge);

                badge.onclick = (e) => {
                    e.stopPropagation();
                    if (inputField) {
                        inputField.value = fillValue;
                        inputField.style.border = "2px solid #28a745";
                        badge.style.background = '#6c757d';
                        if (!badge.innerText.includes('✓')) badge.innerText += ' ✓';

                        // Trigger input events for any reactive logic on the page
                        inputField.dispatchEvent(new Event('input', { bubbles: true }));
                        inputField.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                };
            }
            badge.innerText = badgeText;
            if (inputField && inputField.style.border !== "2px solid rgb(40, 167, 69)") {
                inputField.style.border = "2px dashed #28a745";
            }
        };

        // Helper to show fetched value as a floating badge (does NOT replace form content)
        const fillField = (key, data) => {
            try {
                const allElements = Array.from(document.querySelectorAll('label, b, span, td, div.bold, div.text-right'));
                const searchKey = paramToLabelMap[key] || key;
                const targetLabel = allElements.find(el => el.innerText.toUpperCase().includes(searchKey.toUpperCase()));
                if (targetLabel) {
                    const parent = targetLabel.closest('.form-group, .row, tr');
                    const input = parent ? parent.querySelector('textarea, input') : null;
                    const badgeText = `📋 ${data.value} (${data.date})`;
                    const fillValue = formatValue(key, data.value);

                    addMiasBadge(targetLabel, badgeText, fillValue, input);
                }
            } catch (err) {
                console.warn(`Could not show badge for ${key}:`, err);
            }
        };

        let foundCount = 0;

        // Progressive callback: fires for EACH parameter as it's found
        const onResult = (key, data) => {
            console.log(`✅ [History Check] Result received for ${key}: ${data.value}`);
            foundCount++;
            const label = paramToLabelMap[key] || key;
            summaryDiv.innerText += `✅ ${label}: ${data.value} (${data.date})\n`;
            showOnPagePopup(`Found ${foundCount}/${Object.keys(targetParams).length}: ${label} = ${data.value}`, btn);
            fillField(key, data);
        };

        let results = null;

        const attemptPath = async (basePath) => {
            const lengths = [6, 5, 4];
            for (const len of lengths) {
                const fId = pid.length > len ? pid.slice(-len) : pid;
                const fUrl = `${basePath}?id=${fId}&type=all`;
                console.log(`🔗 Trying URL (${len} digits): ${fUrl}`);

                if (results) delete results._error;
                results = await fetchHistoricParameters(fUrl, { ...targetParams }, potentialParams, onResult, pid);

                // If we found history, stop retrying
                if (foundCount > 0) return true;

                // Otherwise, log and continue to the next length
                console.log(`⚠️ [Fallback] No history found on ${len}-digit ID (or PID mismatch). Retrying next...`);
                summaryDiv.innerText += `⚠️ Failed on ${len}-digit ID. Retrying...\n`;
            }
            return false;
        };

        // 1. Try UI search approach first
        let success = false;
        const txtPid = document.getElementById('txtpidview');
        const searchBtn = document.querySelector('a[onclick*="selectpatientforview"]');

        if (txtPid && searchBtn) {
            console.log("🚀 Using UI-based background search for PID...");
            if (results) delete results._error;
            results = await fetchHistoricParametersUI(pid, { ...targetParams }, potentialParams, onResult, true); // background=true
            if (foundCount > 0) success = true;
        }

        // 2. Fallback: Try primary iframe path
        if (!success) {
            console.log("⚠️ [Fallback] UI search failed or incomplete. Falling back to iframe URL method...");
            success = await attemptPath(baseUrl);
        }

        // 2. Fallback: If PID starts with 22-26 and no results found, retry on the /Casesheet/ path with [6, 5, 4] digits
        if (!success && /^2[2-6]/.test(pid)) {
            console.log("⚠️ [Fallback] No results from /Faculty/ path. Retrying with /Casesheet/ path...");
            summaryDiv.innerText += "⚠️ No history in Faculty path. Trying Casesheet path...\n";
            await attemptPath('../Casesheet/Casesheetview.aspx');
        }

        // Show not-found parameters
        for (const [key, data] of Object.entries(results)) {
            if (!data) {
                summaryDiv.innerText += `❌ ${paramToLabelMap[key] || key}: Not found\n`;
            }
        }

        // --- CALCULATED VALUES: Non-HDL and TG/HDL Ratio ---
        const totalChol = results["Cholesterol (Total)"]?.value;
        const hdl = results["HDL Cholesterol (Direct)"]?.value;
        const tgl = results["Triglycerides"]?.value;

        if (totalChol && hdl) {
            const nonHDL = (totalChol - hdl).toFixed(1);
            const nonHDLText = `Non-HDL (Total Cholesterol - HDL): ${nonHDL} mg/dl (Normal: < 130 mg/dl)`;
            summaryDiv.innerText += `\n🧮 Calculated ${nonHDLText}`;

            const nonHDLSig = "Non-HDL cholesterol is a better predictor of cardiovascular risk as it includes all atherogenic particles like LDL and VLDL.";
            const fullNonHDLVal = `${nonHDL} mg/dl. Significance: ${nonHDLSig}`;

            const allLabels = Array.from(document.querySelectorAll('div.bold, label, td, span'));
            const target = allLabels.find(el => el.innerText.toLowerCase().includes("calculate non hdl cholesterol"));
            if (target) {
                const group = target.closest('.form-group, tr, .row');
                const field = group ? group.querySelector('textarea, input') : null;
                addMiasBadge(target, `🧮 ${nonHDL} (Calculated)`, fullNonHDLVal, field);
            }
        }

        if (tgl && hdl) {
            const tgHdlRatio = (tgl / hdl).toFixed(2);
            const tgHdlText = `TG/HDL Ratio: ${tgHdlRatio} (Normal: < 3.5)`;
            summaryDiv.innerText += `\n🧮 Calculated ${tgHdlText}`;

            const tgHdlSig = "A high TG/HDL ratio (>3.5) is associated with insulin resistance and an increased risk of ischemic heart disease.";
            const fullTgHdlVal = `${tgHdlRatio}. Significance: ${tgHdlSig}`;

            const allLabels = Array.from(document.querySelectorAll('div.bold, label, td, span'));
            const target = allLabels.find(el => el.innerText.toLowerCase().includes("triglycerides to hdl ratio"));
            if (target) {
                const group = target.closest('.form-group, tr, .row');
                const field = group ? group.querySelector('textarea, input') : null;
                addMiasBadge(target, `🧮 ${tgHdlRatio} (Calculated)`, fullTgHdlVal, field);
            }
        }

        if (foundCount === 0) {
            summaryDiv.innerText = "❌ No history found in case sheet.";
            showOnPagePopup("No history found in case sheet.", btn);
        } else {
            showOnPagePopup(`✅ Done! Fetched ${foundCount} parameters.`, btn);
        }
    };

    // Create a dedicated footer container for MIAS tools at the bottom
    let miasFooter = document.getElementById('mias-diagnosis-footer');
    if (!miasFooter) {
        miasFooter = document.createElement('div');
        miasFooter.id = 'mias-diagnosis-footer';
        miasFooter.style.cssText = "margin-top: 20px; padding: 15px; border-top: 2px solid #eee; background: #fff; clear: both;";
        container.appendChild(miasFooter);
    }

    miasFooter.appendChild(btn);

    const csBtn = document.createElement('button');
    csBtn.id = 'btn-open-casesheet';
    csBtn.innerText = "📋 Open Case Sheet";
    csBtn.title = "Opens the patient's case sheet in a new tab";
    csBtn.style.cssText = "margin-left: 10px; background-color: #17a2b8; color: white; border: none; padding: 8px 15px; cursor: pointer; border-radius: 4px; font-weight: bold; font-size: 14px; vertical-align: middle; box-shadow: 0 2px 4px rgba(0,0,0,0.2); transition: all 0.2s;";

    csBtn.onclick = (e) => {
        // 1. Grab the CORRECT URL from the live summary on screen
        const summaryDiv = document.getElementById('mias-live-summary');
        if (summaryDiv) {
            const text = summaryDiv.innerText;
            const match = text.match(/Source:\s*(https?:\/\/[^\s\n]+)/);
            if (match && match[1]) {
                const finalUrl = match[1].replace('/Faculty/', '/Casesheet/');
                console.log("🚀 [csBtn] Opening correct URL from screen:", finalUrl);
                window.open(finalUrl, '_blank');
                return;
            }
        }
        // 2. Fallback: use the old method if no summary exists yet
        const csFetchId = pid.length > 6 ? pid.slice(-6) : pid;
        const csBaseUrl = '../Casesheet/Casesheetview.aspx';
        const csUrl = `${csBaseUrl}?id=${csFetchId}&type=all`;
        console.warn("⚠️ [csBtn] Summary not found, using fallback URL:", csUrl);
        window.open(csUrl, '_blank');
    };
    miasFooter.appendChild(csBtn);

    // --- SMART AUTO-FETCH TRIGGER ---
    if (!container.dataset.autoFetched) {
        container.dataset.autoFetched = "true";
        console.log("🤖 Auto-fetch: Waiting for report form to populate...");

        // Function to check if the report form is ready (has textareas/questions)
        const checkReady = () => {
            const form = document.getElementById('dvdynamicformsubmitted');
            const hasFields = form && form.querySelectorAll('textarea').length > 0;
            const hasLabels = document.body.innerText.toLowerCase().includes('cholesterol') ||
                document.body.innerText.toLowerCase().includes('creatinine');

            if (hasFields || hasLabels) {
                console.log("🚀 Report form ready! Starting parameter fetch...");
                const fetchBtn = document.getElementById('btn-fetch-diagnosis-params');
                if (fetchBtn) fetchBtn.click();
            } else {
                // If not ready, wait and try again (up to 10 seconds)
                if (!window._miasFetchAttempts) window._miasFetchAttempts = 0;
                window._miasFetchAttempts++;
                if (window._miasFetchAttempts < 20) {
                    setTimeout(checkReady, 500);
                } else {
                    console.warn("⚠️ Auto-fetch timed out waiting for report form.");
                }
            }
        };

        checkReady();
    }
}

/**
 * Runs AI Verification on all filled diagnosis fields
 */
async function runAIVerification(btn) {
    showOnPagePopup("🤖 AI is analyzing interpretations...", btn);

    try {
        // Only scan textareas inside the dynamic form, NOT the system fields (Grade, Approve Comments)
        const formContainer = document.getElementById('dvdynamicformsubmitted');
        if (!formContainer) {
            showOnPagePopup("⚠️ No diagnosis form found on this page.", btn);
            return;
        }

        const textareas = formContainer.querySelectorAll('textarea');
        let processedCount = 0;

        console.log(`🤖 AI Verify: Found ${textareas.length} textareas in #dvdynamicformsubmitted`);

        for (const textarea of textareas) {
            const val = textarea.value.trim();
            if (val.length <= 3) continue;

            // Find the label: it's in the sibling div.col-md-4 within the same .form-group
            let paramName = "Unknown Parameter";
            const formGroup = textarea.closest('.form-group');
            if (formGroup) {
                const labelDiv = formGroup.querySelector('.col-md-4');
                if (labelDiv) {
                    paramName = labelDiv.innerText.trim();
                }
            }

            // Clean up
            paramName = paramName.replace(/:$/, '').trim();

            console.log(`🤖 AI Verify: Processing "${paramName}" => "${val.substring(0, 50)}..."`);

            // Show thinking status
            let aiBadge = textarea.parentElement.querySelector('.mias-ai-badge');
            if (!aiBadge) {
                aiBadge = document.createElement('div');
                aiBadge.className = 'mias-ai-badge';
                aiBadge.style.cssText = "margin-top: 5px; padding: 8px 12px; border-radius: 6px; font-size: 12px; line-height: 1.5; border-left: 4px solid #4285f4; background: #f0f4ff; font-family: sans-serif;";
                textarea.parentElement.appendChild(aiBadge);
            }
            aiBadge.innerHTML = "<i>🤖 AI is thinking...</i>";
            aiBadge.style.borderColor = "#4285f4";
            aiBadge.style.background = "#f0f4ff";

            const prompt = `You are a medical lab expert evaluating a student's work.

QUESTION ASKED: ${paramName}
STUDENT'S ANSWER: ${val}

TASK:
1. Is the value correct and the interpretation medically accurate?
2. Give a Score from 0 to 10 (10 = perfect).
3. Provide a brief 1-sentence explanation.

RESPOND EXACTLY IN THIS FORMAT:
SCORE: [number] | EXPLANATION: [one sentence]`;

            const response = await getGeminiResponse(prompt);

            if (response && response.includes("SCORE:")) {
                const scoreMatch = response.match(/SCORE:\s*(\d+)/);
                const score = scoreMatch ? parseInt(scoreMatch[1]) : 0;
                const isGood = score >= 8;
                aiBadge.innerHTML = `<b>🤖 AI:</b> ${response}`;
                aiBadge.style.borderColor = isGood ? "#28a745" : "#dc3545";
                aiBadge.style.background = isGood ? "#f0fff4" : "#fff5f5";
                processedCount++;
            } else {
                aiBadge.innerHTML = `⚠️ ${response || "AI could not process this entry."}`;
                aiBadge.style.borderColor = "#ffc107";
                aiBadge.style.background = "#fffbea";
            }
        }

        if (processedCount === 0) {
            showOnPagePopup("⚠️ No filled fields found to verify.", btn);
        } else {
            showOnPagePopup(`✅ AI Verified ${processedCount} fields!`, btn);
        }

    } catch (err) {
        console.error("AI Verification Error:", err);
        showOnPagePopup("❌ AI Error: " + err.message, btn);
    }
}

/**
 * Injects the AI bridge script into the page's MAIN world via external file (CSP-safe)
 */
function ensureAIBridge() {
    if (document.getElementById('mias-ai-bridge')) return;

    const script = document.createElement('script');
    script.id = 'mias-ai-bridge';
    script.src = chrome.runtime.getURL('ai_bridge.js');
    document.documentElement.appendChild(script);
}

/**
 * Helper to call Gemini Nano via injected page bridge
 */
async function getGeminiResponse(promptText) {
    ensureAIBridge();

    return new Promise((resolve) => {
        const requestId = 'ai_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);

        function onResponse(e) {
            if (e.detail.id !== requestId) return;
            window.removeEventListener('mias-ai-response', onResponse);
            if (e.detail.success) {
                resolve(e.detail.response);
            } else {
                resolve("Error: " + e.detail.error);
            }
        }

        window.addEventListener('mias-ai-response', onResponse);

        // Timeout after 30 seconds
        setTimeout(() => {
            window.removeEventListener('mias-ai-response', onResponse);
            resolve("Error: AI request timed out after 30 seconds.");
        }, 30000);

        window.dispatchEvent(new CustomEvent('mias-ai-request', {
            detail: {
                id: requestId,
                prompt: promptText,
                systemPrompt: "You are a concise medical lab evaluator. You provide scores and brief corrections for medical student entries."
            }
        }));
    });
}

// Global Init function for Diagnosis pages
function initDynDiagnosis() {
    console.log("🩺 Initializing Diagnosis helper...");

    // Find the main form container or header to inject the button
    const anchor = document.querySelector('.form-horizontal') ||
        document.querySelector('#pagemainheader') ||
        document.querySelector('.normalalertheader') ||
        document.querySelector('.widget-head');

    if (anchor) {
        injectDynDiagnosisUI(anchor);
    } else {
        // Fallback: try again after a delay if the page is slow
        setTimeout(() => {
            const retryAnchor = document.querySelector('.form-horizontal') || document.querySelector('.widget-head');
            if (retryAnchor) injectDynDiagnosisUI(retryAnchor);
        }, 2000);
    }
}

// Global Init function for Diagnosis Dashboard (List View)
function initDynDiagnosisDashboard() {
    console.log("📊 Initializing DynDiagnosis Dashboard helper...");

    // Create floating counter (similar to suppress script button)
    let floatingCounter = document.getElementById('mias-pending-float');
    if (!floatingCounter) {
        floatingCounter = document.createElement('div');
        floatingCounter.id = 'mias-pending-float';
        Object.assign(floatingCounter.style, {
            position: 'fixed',
            bottom: '60px',
            right: '10px',
            zIndex: '10005',
            backgroundColor: '#007bff',
            color: 'white',
            padding: '10px 18px',
            borderRadius: '50px',
            boxShadow: '0 4px 15px rgba(0,0,0,0.3)',
            fontWeight: 'bold',
            fontSize: '14px',
            cursor: 'default',
            display: 'flex',
            alignItems: 'center',
            border: '2px solid white',
            transition: 'all 0.3s ease',
            opacity: '0.9'
        });
        document.body.appendChild(floatingCounter);
        floatingCounter.title = 'Drag to move';
        _miasMakeDraggable(floatingCounter, { storageKey: 'mias_pos_pending_float' });
    }

    const updateCounts = () => {
        // Map tab hrefs to their container IDs
        const tabMap = {
            '#newpatient': '#dvpendingpatient',
            '#oldpatient': '#dvapprovedpatient',
            '#rejectpatient': '#dvrejectpatient'
        };

        const tabs = document.querySelectorAll('#myTab a[data-toggle="tab"]');
        let totalPending = 0;

        tabs.forEach(tab => {
            const targetHref = tab.getAttribute('href');
            const containerSelector = tabMap[targetHref];

            if (containerSelector) {
                const container = document.querySelector(containerSelector);
                if (container) {
                    const count = container.querySelectorAll('.user').length;
                    if (targetHref === '#newpatient') totalPending = count;

                    // Get base text without numbers
                    let baseText = tab.innerText.replace(/\s*\(\d+\)\s*$/, '').trim();

                    // Create floating badge
                    let badge = tab.querySelector('.mias-count-badge');
                    if (!badge) {
                        badge = document.createElement('span');
                        badge.className = 'mias-count-badge';
                        badge.style.cssText = "margin-left: 6px; background-color: #ffc107; color: black; padding: 2px 6px; border-radius: 12px; font-size: 12px; font-weight: bold; vertical-align: middle; box-shadow: 0 1px 2px rgba(0,0,0,0.2);";
                        tab.innerHTML = baseText; // Reset to text only
                        tab.appendChild(badge);
                    }
                    badge.innerText = count;
                }
            }
        });

        // Update floating counter
        if (floatingCounter) {
            floatingCounter.innerHTML = `🕒 Pending Patients: <span style="background: white; color: #007bff; padding: 2px 10px; border-radius: 20px; margin-left: 10px; font-size: 16px;">${totalPending}</span>`;
            floatingCounter.style.display = totalPending > 0 ? 'flex' : 'none';
        }
    };

    // Run initially and set an interval fallback for dynamic loads
    setTimeout(updateCounts, 500);
    setInterval(updateCounts, 2000);

    // Set up observer to watch for dynamic loading of patients
    const tabContent = document.getElementById('myTabContent');
    if (tabContent) {
        const _throttledTabContentCheck = _miasThrottle(() => {
            updateCounts();
        }, 1000); // Throttled to run at most once per second

        const observer = new MutationObserver(_throttledTabContentCheck);
        observer.observe(tabContent, { childList: true, subtree: true });
    }
}

const currentUrl = window.location.href.toLowerCase();
if (currentUrl.includes("dyndiagnosissubmit.aspx")) {
    initDynDiagnosis();
} else if (currentUrl.includes("dyndiagnosis.aspx")) {
    initDynDiagnosisDashboard();
} else if (currentUrl.includes("labtestapprove.aspx")) {


    // Global helper to save unknown tests
    window.saveUnknownTest = function (testName) {
        if (!testName || testName.includes("Unknown")) return;
        chrome.storage.local.get(['mias_unknown_tests'], (res) => {
            let tests = res.mias_unknown_tests || [];
            if (!tests.includes(testName)) {
                tests.push(testName);
                chrome.storage.local.set({ mias_unknown_tests: tests });
                console.log(`[MIAS] Saved unknown test: ${testName}`);
            }
        });
    };



    if (sessionStorage.getItem('mias_auto_running') === 'true') {
        console.log("🤖 Resuming MIAS auto-run...");
        setTimeout(openNextReport, 1500); // Wait 1.5s for table/DOM to load fully
    }

    // ======================================================================
    // WATCHDOG TIMER — Detects when the auto-run chain has stalled and recovers
    // Checks every 10 seconds. If auto-running is ON but no action has happened
    // in the last 20 seconds, it assumes the chain is stuck and forces recovery.
    // ======================================================================
    setInterval(() => {
        if (sessionStorage.getItem('mias_auto_running') !== 'true') return;
        const lastAction = window._miasLastActionTime || 0;
        const elapsed = Date.now() - lastAction;
        if (elapsed > 20000) {
            console.warn(`🔧 [MIAS Watchdog] Chain stalled for ${Math.round(elapsed / 1000)}s. Forcing recovery...`);
            window._miasLastActionTime = Date.now(); // Prevent re-firing immediately

            // Close any open modal first
            const closeButton = document.querySelector('#mdlpopupaction .modal-header .close') || document.querySelector('#mdlpopupaction [data-dismiss="modal"]');
            const modal = document.querySelector('#mdlpopupaction');
            const isModalOpen = modal && modal.style.display !== 'none';

            if (isModalOpen && closeButton) {
                window.miasRobotClosing = true;
                closeButton.click();
                let currentIdx = parseInt(sessionStorage.getItem('mias_next_row_index') || '0', 10);
                sessionStorage.setItem('mias_next_row_index', (currentIdx + 1).toString());
                setTimeout(() => {
                    window.miasRobotClosing = false;
                    openNextReport();
                }, 1500);
            } else {
                // Modal not open — just try to open next report
                openNextReport();
            }
        }
    }, 10000);
}

// MAIN ASSISTANT TRIGGER (for LabTestApprove)
document.addEventListener('click', (event) => {
    // ... rest of the existing click listener ...
    const approveButtonSelector = '#tblpending > tbody > tr > td:nth-child(6) > button';
    const approveButton = event.target.closest(approveButtonSelector);

    if (approveButton) {
        const clickedRow = approveButton.closest('tr');
        const allRows = Array.from(clickedRow.parentElement.children);
        const clickedIndex = allRows.indexOf(clickedRow);

        // Start auto-running and set target index when a row is clicked
        sessionStorage.setItem('mias_auto_running', 'false'); // assistant build
        sessionStorage.setItem('mias_next_row_index', clickedIndex.toString());
        nextRowIndex = clickedIndex + 1;

        previousReportData = null;
        const patientDetailLink = clickedRow.querySelector('td:nth-child(2) > a');
        const patientDetailUrl = patientDetailLink ? patientDetailLink.href : null;

        showOnPagePopup('Analyzing...', approveButton);

        waitForElement("#mdlpopupaction", (modalElement) => {
            if (patientDetailUrl) {
                fetchAndDisplayPatientInfo(patientDetailUrl);
            }

            const manualCloseObserver = new MutationObserver(() => {
                if (modalElement.style.display === 'none') {
                    if (modalObserverInterval) {
                        clearInterval(modalObserverInterval);
                        modalObserverInterval = null;
                    }
                    const detailsSpan = document.getElementById('patient-age-gender-details');
                    if (detailsSpan) detailsSpan.remove();

                    const caseSheetBtn = document.getElementById('btn-modal-casesheet');
                    if (caseSheetBtn) caseSheetBtn.remove();

                    // If modal closed manually (not by robot skip), stop auto-running!
                    if (!window.miasRobotClosing) {
                        console.log("⏹️ Modal closed manually. Stopping auto-run.");
                        sessionStorage.setItem('mias_auto_running', 'false');
                    }

                    manualCloseObserver.disconnect();
                }
            });
            manualCloseObserver.observe(modalElement, { attributes: true, attributeFilter: ['style'] });

            waitForElement("table tbody tr", () => {
                analyzeAndSetGrade();
            }, modalElement);
        });
    }
});

// ============================================================
// SELF-CONTAINED: Floating Approve Comments Dropdown
// This runs independently of all other code above.
// ============================================================
(function () {
    try {
        const url = window.location.href.toLowerCase();
        if (!url.includes('dyndiagnosissubmit.aspx')) return;

        console.log('🔧 [MIAS] Self-contained floating dropdown initializing...');

        // --- GOOGLE SHEET LOGGING LOGIC ---
        const GOOGLE_SHEET_URL = 'https://script.google.com/macros/s/AKfycbzPyBY_Z57uMdX_fQzDP4sHgsGWswk9Gn0xqU59yOFeKsA-_MFPdOEEmKAabqFJfKtI/exec';

        function extractTestName() {
            // Priority 1: Check the specific ID provided
            const treatmentEl = document.getElementById('cphbody_txttreatment');
            if (treatmentEl) {
                let text = treatmentEl.innerText || "";
                // Remove any child badges/labels if they exist
                const badge = treatmentEl.querySelector('.mias-lab-badge');
                if (badge) text = text.replace(badge.innerText, '');

                // Clean up the MBBS Phase prefix
                return text.replace(/MBBS PHASE [I1]\s*-\s*/i, '').trim();
            }

            const bodyText = document.body.innerText;
            const markers = ["MBBS PHASE I -", "MBBS PHASE 1 -", "Diagnosis:"];
            for (const marker of markers) {
                if (bodyText.includes(marker)) {
                    try {
                        const parts = bodyText.split(marker);
                        if (parts.length > 1) {
                            return parts[1].trim().split('\n')[0].trim();
                        }
                    } catch (e) { }
                }
            }
            return "Unknown Test";
        }

        async function logRejection() {
            const pid = getPID() || "N/A";
            const testName = extractTestName();
            const comments = document.getElementById('cphbody_txtapprovecontent')?.value || "";
            const userEl = document.getElementById('username');
            const rejectedBy = userEl ? userEl.textContent.split('\n')[0].replace('Mr. ', '').replace('Ms. ', '').trim() : "Unknown";

            // Retrieve the inherited 'Submitted By' name
            const submittedBy = localStorage.getItem('mias_last_submitted_by') || "N/A";

            const now = new Date();
            // Format date consistently as DD/MM/YYYY
            const day = String(now.getDate()).padStart(2, '0');
            const month = String(now.getMonth() + 1).padStart(2, '0');
            const year = now.getFullYear();
            const dateStr = `${day}/${month}/${year}`;

            // Use URLSearchParams for maximum compatibility with Google Apps Script e.parameter
            const params = new URLSearchParams();
            params.append('pid', pid);
            params.append('testName', testName);
            params.append('comments', comments);
            params.append('date', dateStr);
            params.append('time', now.toLocaleTimeString());
            params.append('rejectedBy', rejectedBy);
            params.append('submittedBy', submittedBy);

            console.log('🛑 [MIAS] Sending Rejection to Sheet:', Object.fromEntries(params));

            if (GOOGLE_SHEET_URL.includes('YOUR_GOOGLE')) return;

            if (navigator.sendBeacon) {
                // sendBeacon with URLSearchParams sends as application/x-www-form-urlencoded
                navigator.sendBeacon(GOOGLE_SHEET_URL, params);
            } else {
                fetch(GOOGLE_SHEET_URL, {
                    method: 'POST',
                    mode: 'no-cors',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: params.toString()
                });
            }
        }

        // Watch for Reject button click with Interception
        document.addEventListener('click', function (e) {
            const btn = e.target.closest('#cphbody_btnReject, #btnReject, [id*="btnReject"]');
            if (btn && !btn.dataset.miasLogging) {
                // If the page validation passes, we log
                const originalOnClick = btn.onclick;
                let isValid = true;
                if (typeof originalOnClick === 'function') {
                    isValid = originalOnClick.call(btn, e);
                }

                if (isValid !== false) {
                    e.preventDefault(); // Pause the submission
                    btn.dataset.miasLogging = 'true';

                    // Show Toast
                    if (typeof window.miasShowStatus === 'function') {
                        window.miasShowStatus('🚫 Report Rejected! Logging to Sheet...', false);
                    }

                    logRejection();

                    // Delay submission for 1.2 seconds to ensure send and toast visibility
                    setTimeout(() => {
                        btn.click();
                    }, 1200);
                }
            }
        }, true);

        function injectFloatingDropdown() {
            if (document.getElementById('mias-floating-approve-dropdown')) return;
            // ... rest of the existing injectFloatingDropdown code ...

            const box = document.createElement('div');
            box.id = 'mias-floating-approve-dropdown';
            box.style.cssText = 'position:fixed; bottom:80px; right:10px; z-index:99999; background:#fff; padding:12px; border-radius:8px; box-shadow:0 4px 15px rgba(0,0,0,0.25); border:2px solid #17a2b8; display:flex; flex-direction:column; gap:8px; font-family:Arial,sans-serif; width: 300px;';

            const titleContainer = document.createElement('div');
            titleContainer.style.cssText = 'display:flex; justify-content:space-between; align-items:center; margin-bottom: 4px;';

            const title = document.createElement('span');
            title.textContent = '📋 Quick Approve Comments';
            title.style.cssText = 'font-weight:bold; font-size:13px; color:#17a2b8;';

            const btnContainer = document.createElement('div');
            btnContainer.style.cssText = 'display:flex; gap: 10px;';

            const addBtn = document.createElement('button');
            addBtn.type = 'button';
            addBtn.innerHTML = '➕';
            addBtn.title = 'Add new comment';
            addBtn.style.cssText = 'background:none; border:none; cursor:pointer; font-size:14px; padding:0; display:flex; align-items:center;';

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.innerHTML = '🗑️';
            removeBtn.title = 'Remove selected comment';
            removeBtn.style.cssText = 'background:none; border:none; cursor:pointer; font-size:14px; padding:0; display:flex; align-items:center;';

            btnContainer.appendChild(addBtn);
            btnContainer.appendChild(removeBtn);
            titleContainer.appendChild(title);
            titleContainer.appendChild(btnContainer);
            titleContainer.title = 'Drag to move';
            _miasMakeDraggable(box, { handle: titleContainer, storageKey: 'mias_pos_comments_box' });

            // Status Message Area
            const statusMsg = document.createElement('div');
            statusMsg.style.cssText = 'display:none; font-size:11px; padding:4px; border-radius:4px; text-align:center; font-weight:bold;';

            window.miasShowStatus = function (text, isError = false) {
                statusMsg.textContent = text;
                statusMsg.style.display = 'block';
                statusMsg.style.backgroundColor = isError ? '#f8d7da' : '#d4edda';
                statusMsg.style.color = isError ? '#721c24' : '#155724';
                setTimeout(() => { statusMsg.style.display = 'none'; }, 3000);
            }

            function showStatus(text, isError) {
                window.miasShowStatus(text, isError);
            }

            // Add Comment Form (Initially Hidden)
            const addForm = document.createElement('div');
            addForm.id = 'mias-add-comment-form';
            addForm.style.cssText = 'display:none; flex-direction:column; gap:6px; background:#f8f9fa; padding:10px; border-radius:6px; border:1px solid #dee2e6; margin-top:5px;';

            const titleInput = document.createElement('input');
            titleInput.placeholder = 'Comment Title (e.g. ✅ Good)';
            titleInput.style.cssText = 'width:100%; padding:5px; font-size:12px; border:1px solid #ccc; border-radius:4px; box-sizing:border-box;';

            const textInput = document.createElement('textarea');
            textInput.placeholder = 'Full comment text...';
            textInput.rows = 2;
            textInput.style.cssText = 'width:100%; padding:5px; font-size:12px; border:1px solid #ccc; border-radius:4px; resize:vertical; box-sizing:border-box;';

            const saveBtn = document.createElement('button');
            saveBtn.type = 'button';
            saveBtn.textContent = 'Save Comment';
            saveBtn.style.cssText = 'background:#17a2b8; color:white; border:none; padding:6px; border-radius:4px; font-size:12px; cursor:pointer; font-weight:bold;';

            addForm.appendChild(titleInput);
            addForm.appendChild(textInput);
            addForm.appendChild(saveBtn);

            const sel = document.createElement('select');
            sel.style.cssText = 'width:100%; padding:6px; border:1px solid #ccc; border-radius:4px; font-size:12px; cursor:pointer;';

            const STORAGE_KEY = 'mias_custom_approve_comments';

            const defaultOpts = [
                ['✅ Interpretation is correct', 'The biochemistry values are correctly interpreted and medically accurate.'],
                ['✅ Perfect correlation', 'Perfect correlation with clinical findings. Well done.'],
                ['⚠️ Error in Potassium', 'There is an error in interpreting Potassium values. Please review the reference ranges.'],
                ['⚠️ History missing', 'The interpretation fails to correlate the current findings with the patient\'s historical lab data.'],
                ['⚠️ Ref range mismatch', 'Reference ranges were not properly considered in this biochemistry interpretation review.'],
                ['⚠️ Critical values missed', 'Critical values were identified in the report but were not properly highlighted in your interpretation.'],
                ['❌ Incorrect interpretation', 'The interpretation provided is medically incorrect for the current biochemistry report. Please re-evaluate.'],
                ['❌ Clinical mismatch', 'The patient\'s reported clinical condition and these lab values do not match the interpretation provided.']
            ];

            function loadComments() {
                const stored = localStorage.getItem(STORAGE_KEY);
                if (stored) {
                    try {
                        return JSON.parse(stored);
                    } catch (e) {
                        return defaultOpts;
                    }
                }
                return defaultOpts;
            }

            function saveComments(comments) {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(comments));
            }

            function renderOptions() {
                sel.innerHTML = '';
                const emptyOp = document.createElement('option');
                emptyOp.textContent = '-- Select a Comment --';
                emptyOp.value = '';
                sel.appendChild(emptyOp);

                const currentComments = loadComments();
                currentComments.forEach(function (o, index) {
                    const op = document.createElement('option');
                    op.textContent = o[0];
                    op.value = o[1];
                    op.dataset.index = index;
                    sel.appendChild(op);
                });
            }

            renderOptions();

            sel.addEventListener('change', function () {
                if (!sel.value) return;
                const ta = document.getElementById('cphbody_txtapprovecontent');
                if (ta) {
                    ta.value = ta.value.trim() ? ta.value.trim() + '\n' + sel.value : sel.value;
                    ta.dispatchEvent(new Event('input', { bubbles: true }));
                    ta.dispatchEvent(new Event('change', { bubbles: true }));
                    ta.style.backgroundColor = '#d4edda';
                    setTimeout(function () { ta.style.backgroundColor = ''; }, 500);
                    showStatus('Comment Injected!');
                }
            });

            addBtn.addEventListener('click', function (e) {
                e.preventDefault();
                addForm.style.display = addForm.style.display === 'none' ? 'flex' : 'none';
                if (addForm.style.display === 'flex') titleInput.focus();
            });

            saveBtn.addEventListener('click', function (e) {
                e.preventDefault();
                const titleStr = titleInput.value.trim();
                const textStr = textInput.value.trim();

                if (!titleStr || !textStr) {
                    showStatus('Please fill all fields', true);
                    return;
                }

                const currentComments = loadComments();
                currentComments.push([titleStr, textStr]);
                saveComments(currentComments);
                renderOptions();

                titleInput.value = '';
                textInput.value = '';
                addForm.style.display = 'none';
                sel.selectedIndex = currentComments.length;
                showStatus('Saved Successfully!');
            });

            removeBtn.addEventListener('click', function (e) {
                e.preventDefault();
                const selectedOption = sel.options[sel.selectedIndex];
                if (!selectedOption || !selectedOption.value) {
                    showStatus('Select a comment first', true);
                    return;
                }

                const index = parseInt(selectedOption.dataset.index);
                if (isNaN(index)) return;

                // Removed confirm() as it gets suppressed
                const currentComments = loadComments();
                currentComments.splice(index, 1);
                saveComments(currentComments);
                renderOptions();
                showStatus('Comment Removed');
            });

            box.appendChild(titleContainer);
            box.appendChild(statusMsg);
            box.appendChild(sel);
            box.appendChild(addForm);
            document.body.appendChild(box);
            console.log('✅ [MIAS] Floating dropdown with inline status injected successfully!');
        }

        // Try immediately
        if (document.body) {
            injectFloatingDropdown();
        }
        // Also try after DOM is ready
        document.addEventListener('DOMContentLoaded', injectFloatingDropdown);
        // Also try after a delay as a fallback
        setTimeout(injectFloatingDropdown, 1000);
        setTimeout(injectFloatingDropdown, 3000);

    } catch (e) {
        console.error('[MIAS] Floating dropdown error:', e);
    }
})();

// --- NEW UI (Tailwind List) Age and Gender Detection ---
(function () {
    const ageGenderCache = new Map(); // Cache to prevent fetch loops

    function fetchAndInjectAgeGender() {
        // Only target elements that haven't been processed yet
        const pTags = document.querySelectorAll('p.text-text-muted:not([data-age-fetched="true"])');

        pTags.forEach(p => {
            const text = (p.textContent || '').trim();
            // Match format: "Name· 123456789012"
            const match = text.match(/·\s*(\d{10,15})/);
            if (match) {
                const pid = match[1];
                p.setAttribute('data-age-fetched', 'true'); // mark as fetching

                const injectBadge = (Age, Gender) => {
                    const shortGender = Gender ? Gender.charAt(0).toUpperCase() : 'N/A';
                    const badge = document.createElement('span');
                    badge.className = 'mias-tailwind-age-gender';
                    badge.style.cssText = 'margin-left: 6px; font-weight: 600; color: #4b5563; font-size: 0.7rem; background: #e5e7eb; padding: 1px 5px; border-radius: 4px;';
                    badge.innerText = `Age: ${Age || 'N/A'} | ${shortGender}`;
                    p.appendChild(badge);
                };

                if (ageGenderCache.has(pid)) {
                    const cached = ageGenderCache.get(pid);
                    if (cached !== 'FETCHING' && cached !== 'ERROR') {
                        injectBadge(cached.Age, cached.Gender);
                    }
                    return; // Already fetched or currently fetching
                }

                ageGenderCache.set(pid, 'FETCHING');

                const handlerUrl = `../Handler/Student.ashx?Page=PATIENTHISTORYFACT&Mode=CASEGETPATIENTDETAILS&Pid=${pid}`;
                const fallbackUrl = `/Handler/Student.ashx?Page=PATIENTHISTORYFACT&Mode=CASEGETPATIENTDETAILS&Pid=${pid}`;

                fetch(handlerUrl)
                    .then(res => {
                        if (!res.ok) throw new Error("Relative fetch failed");
                        return res.json();
                    })
                    .catch(() => {
                        return fetch(fallbackUrl).then(r => r.ok ? r.json() : null);
                    })
                    .then(result => {
                        if (result && result.Table && result.Table.length > 0) {
                            const { Age, Gender } = result.Table[0];
                            ageGenderCache.set(pid, { Age, Gender });
                            injectBadge(Age, Gender);
                        } else {
                            ageGenderCache.set(pid, 'ERROR');
                        }
                    })
                    .catch(err => {
                        console.warn("[MIAS] Failed to fetch age/gender for new UI:", err);
                        ageGenderCache.set(pid, 'ERROR');
                    });
            }
        });
    }

    // Run periodically to catch dynamically loaded list items
    setInterval(fetchAndInjectAgeGender, 1500);
})();
/**
 * MIAS Location Spoofing — Runs in the page's MAIN world at document_start
 * so all page scripts (and permission checks) receive Saveetha Medical College coordinates.
 */
(function () {
    'use strict';

    if (window.__MIAS_GEO_SPOOFED__) return;
    try {
        Object.defineProperty(window, '__MIAS_GEO_SPOOFED__', {
            value: true,
            configurable: false
        });
    } catch (_) {
        window.__MIAS_GEO_SPOOFED__ = true;
    }

    const SPOOF_LAT = 13.0242097;
    const SPOOF_LNG = 80.0154629;
    const SPOOF_ACCURACY = 10;

    let nextWatchId = 1;
    const activeWatches = new Map();

    function createFakePosition() {
        const coords = {
            latitude: SPOOF_LAT,
            longitude: SPOOF_LNG,
            accuracy: SPOOF_ACCURACY,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
            speed: null,
            toJSON() {
                return {
                    latitude: this.latitude,
                    longitude: this.longitude,
                    accuracy: this.accuracy,
                    altitude: this.altitude,
                    altitudeAccuracy: this.altitudeAccuracy,
                    heading: this.heading,
                    speed: this.speed
                };
            }
        };

        return {
            coords,
            timestamp: Date.now(),
            toJSON() {
                return {
                    coords: this.coords.toJSON(),
                    timestamp: this.timestamp
                };
            }
        };
    }

    function spoofGetCurrentPosition(success) {
        if (typeof success !== 'function') return;
        setTimeout(() => {
            success(createFakePosition());
        }, 10);
    }

    function spoofWatchPosition(success) {
        const watchId = nextWatchId++;
        if (typeof success !== 'function') {
            return watchId;
        }

        const initialTimer = setTimeout(() => {
            if (!activeWatches.has(watchId)) return;
            success(createFakePosition());

            const intervalId = setInterval(() => {
                if (!activeWatches.has(watchId)) return;
                success(createFakePosition());
            }, 10000);

            const entry = activeWatches.get(watchId);
            if (entry) entry.intervalId = intervalId;
        }, 10);

        activeWatches.set(watchId, { initialTimer, intervalId: null });
        return watchId;
    }

    function spoofClearWatch(watchId) {
        const entry = activeWatches.get(watchId);
        if (!entry) return;
        if (entry.initialTimer !== null) clearTimeout(entry.initialTimer);
        if (entry.intervalId !== null) clearInterval(entry.intervalId);
        activeWatches.delete(watchId);
    }

    function defineMethod(target, name, fn) {
        if (!target) return false;
        try {
            Object.defineProperty(target, name, {
                value: fn,
                writable: true,
                configurable: true
            });
            return true;
        } catch (_) {
            try {
                target[name] = fn;
                return true;
            } catch (__) {
                return false;
            }
        }
    }

    const geoProto = typeof Geolocation !== 'undefined' ? Geolocation.prototype : null;
    if (geoProto) {
        defineMethod(geoProto, 'getCurrentPosition', spoofGetCurrentPosition);
        defineMethod(geoProto, 'watchPosition', spoofWatchPosition);
        defineMethod(geoProto, 'clearWatch', spoofClearWatch);
    } else if (navigator.geolocation) {
        defineMethod(navigator.geolocation, 'getCurrentPosition', spoofGetCurrentPosition);
        defineMethod(navigator.geolocation, 'watchPosition', spoofWatchPosition);
        defineMethod(navigator.geolocation, 'clearWatch', spoofClearWatch);
    }

    if (!navigator.geolocation) {
        try {
            Object.defineProperty(navigator, 'geolocation', {
                value: {
                    getCurrentPosition: spoofGetCurrentPosition,
                    watchPosition: spoofWatchPosition,
                    clearWatch: spoofClearWatch
                },
                configurable: true
            });
        } catch (_) {}
    }

    // Spoof Permissions API so sites checking geolocation permission see "granted"
    const permProto = typeof Permissions !== 'undefined' ? Permissions.prototype : null;
    const permTarget = permProto && typeof permProto.query === 'function'
        ? permProto
        : (navigator.permissions && typeof navigator.permissions.query === 'function' ? navigator.permissions : null);

    if (permTarget) {
        const originalQuery = permTarget.query;
        defineMethod(permTarget, 'query', function (descriptor) {
            if (descriptor && descriptor.name === 'geolocation') {
                return Promise.resolve({
                    name: 'geolocation',
                    state: 'granted',
                    onchange: null,
                    addEventListener() {},
                    removeEventListener() {},
                    dispatchEvent() { return true; }
                });
            }
            return originalQuery.apply(this, arguments);
        });
    }

    console.log('📍 [MIAS] Geolocation spoof active (MAIN world):', SPOOF_LAT, SPOOF_LNG);
})();

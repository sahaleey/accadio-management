export function gpsFix(): Promise<{
  latitude: number;
  longitude: number;
  accuracy: number;
  heading: number | null;
  observedAt: string;
}> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(
        new Error(
          "GPS is unavailable. Use a location-enabled browser over HTTPS.",
        ),
      );
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) =>
        resolve({
          latitude: p.coords.latitude,
          longitude: p.coords.longitude,
          accuracy: p.coords.accuracy,
          heading: p.coords.heading,
          observedAt: new Date(p.timestamp).toISOString(),
        }),
      () =>
        reject(
          new Error(
            "Allow location access and enable device location to continue. Tracking runs only during an on-duty shift.",
          ),
        ),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    );
  });
}

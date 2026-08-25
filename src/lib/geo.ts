export type LatLng = { lat: number; lng: number };

export type CityViewport = {
  northeast: LatLng;
  southwest: LatLng;
};

export type CitySearchBounds = {
  center: LatLng;
  /** Maksimalna udaljenost od centra grada (metri) za prihvatanje leada. */
  radiusMeters: number;
  viewport: CityViewport;
};

export type GridCell = LatLng & { radiusMeters: number };

export type CitySpanKm = {
  widthKm: number;
  heightKm: number;
};

export type GridDimensions = {
  cols: number;
  rows: number;
};

export type CitySearchGrid = {
  cells: GridCell[];
  cols: number;
  rows: number;
  widthKm: number;
  heightKm: number;
};

export const TARGET_CELL_KM = 2;
export const MAX_GRID_CELLS = 400;

const EARTH_RADIUS_M = 6_371_000;
const MIN_SPAN_KM = 0.01;

export function haversineMeters(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;

  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function boundsFromViewport(viewport: CityViewport): CitySearchBounds {
  const center = {
    lat: (viewport.northeast.lat + viewport.southwest.lat) / 2,
    lng: (viewport.northeast.lng + viewport.southwest.lng) / 2,
  };

  const corners: LatLng[] = [
    viewport.northeast,
    viewport.southwest,
    { lat: viewport.northeast.lat, lng: viewport.southwest.lng },
    { lat: viewport.southwest.lat, lng: viewport.northeast.lng },
  ];

  const maxCornerDistance = Math.max(
    ...corners.map((corner) => haversineMeters(center, corner))
  );

  return {
    center,
    radiusMeters: Math.ceil(maxCornerDistance * 1.12),
    viewport,
  };
}

export function citySpanKm(viewport: CityViewport): CitySpanKm {
  const { northeast: ne, southwest: sw } = viewport;

  return {
    widthKm:
      haversineMeters(
        { lat: sw.lat, lng: sw.lng },
        { lat: sw.lat, lng: ne.lng }
      ) / 1000,
    heightKm:
      haversineMeters(
        { lat: sw.lat, lng: sw.lng },
        { lat: ne.lat, lng: sw.lng }
      ) / 1000,
  };
}

/** Broj kolona/redova: cilj 2 km po kvadratu, max 400 ćelija, pravougaono. */
export function computeGridDimensions(
  widthKm: number,
  heightKm: number
): GridDimensions {
  const width = Math.max(widthKm, MIN_SPAN_KM);
  const height = Math.max(heightKm, MIN_SPAN_KM);

  let cols = Math.max(1, Math.ceil(width / TARGET_CELL_KM));
  let rows = Math.max(1, Math.ceil(height / TARGET_CELL_KM));

  if (cols * rows <= MAX_GRID_CELLS) {
    return { cols, rows };
  }

  rows = Math.max(
    1,
    Math.round(Math.sqrt((MAX_GRID_CELLS * height) / width))
  );
  rows = Math.min(rows, MAX_GRID_CELLS);
  cols = Math.max(1, Math.min(MAX_GRID_CELLS, Math.floor(MAX_GRID_CELLS / rows)));

  while (
    (cols + 1) * rows <= MAX_GRID_CELLS &&
    width / (cols + 1) >= height / rows
  ) {
    cols += 1;
  }

  while (
    cols * (rows + 1) <= MAX_GRID_CELLS &&
    height / (rows + 1) >= width / cols
  ) {
    rows += 1;
  }

  return { cols, rows };
}

function buildGridCells(
  viewport: CityViewport,
  cols: number,
  rows: number
): GridCell[] {
  const { northeast: ne, southwest: sw } = viewport;
  const latStep = (ne.lat - sw.lat) / rows;
  const lngStep = (ne.lng - sw.lng) / cols;
  const cells: GridCell[] = [];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const lat = sw.lat + (row + 0.5) * latStep;
      const lng = sw.lng + (col + 0.5) * lngStep;
      const center = { lat, lng };

      const radiusFromLat = haversineMeters(center, {
        lat: lat + latStep / 2,
        lng,
      });
      const radiusFromLng = haversineMeters(center, {
        lat,
        lng: lng + lngStep / 2,
      });

      const radiusMeters = Math.min(
        50_000,
        Math.ceil(Math.max(radiusFromLat, radiusFromLng) * 1.15)
      );

      cells.push({ lat, lng, radiusMeters: Math.max(radiusMeters, 500) });
    }
  }

  return cells;
}

export function orderCellsFromCenter(cells: GridCell[], center: LatLng) {
  return [...cells].sort(
    (left, right) =>
      haversineMeters(center, left) - haversineMeters(center, right)
  );
}

/** Deli viewport na pravougaonu mrežu (~2 km), poređanu od centra ka ivici. */
export function buildCitySearchGrid(
  viewport: CityViewport,
  center: LatLng
): CitySearchGrid {
  const span = citySpanKm(viewport);
  const { cols, rows } = computeGridDimensions(span.widthKm, span.heightKm);

  return {
    cells: orderCellsFromCenter(buildGridCells(viewport, cols, rows), center),
    cols,
    rows,
    widthKm: span.widthKm,
    heightKm: span.heightKm,
  };
}

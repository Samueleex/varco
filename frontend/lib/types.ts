// Tipi delle risposte delle funzioni Supabase (backend/supabase/migrations/0004_*.sql)

export type Profile = "wheelchair" | "reduced_mobility" | "shortest";

export type LngLat = [number, number];

export interface Place {
  label: string;
  coords: LngLat;
}

export interface BarrierProps {
  id: number;
  category: string;
  severity: number; // 1 lieve ... 5 impraticabile in carrozzina
  confidence: number | null;
  n_images: number;
  share: number | null;
  source: "ai" | "osm" | "ai+osm";
  description: string | null;
  segment_id: number;
  image_id: string | null;
  image_ids: string[];
}

export interface SegmentSummaryEntry {
  severity: number;
  source?: string;
  [k: string]: unknown;
}

export interface SegmentProps {
  id?: number;
  segment_id?: number;
  seq?: number;
  name: string | null;
  highway: string | null;
  length_m: number;
  n_images?: number;
  score: number | null;
  ai_rating: number | null;
  max_severity?: number | null;
  impassable: boolean;
  barriers: Record<string, SegmentSummaryEntry> | null;
}

export interface Feature<G, P> {
  type: "Feature";
  geometry: G;
  properties: P;
}

export interface FeatureCollection<G, P> {
  type: "FeatureCollection";
  features: Feature<G, P>[];
}

export type LineGeom = { type: "LineString"; coordinates: LngLat[] };
export type PointGeom = { type: "Point"; coordinates: LngLat };

export type BarrierFC = FeatureCollection<PointGeom, BarrierProps>;
export type SegmentFC = FeatureCollection<LineGeom, SegmentProps>;

export interface RouteResult extends SegmentFC {
  properties: {
    profile: Profile;
    found: boolean;
    reason?: string | null;
    length_m: number;
    avg_score: number | null;
    unknown_length_m: number;
    unknown_score: number;
    impassable_segments: number;
    start?: { segment_id: number; distance_m: number };
    end?: { segment_id: number; distance_m: number };
    barriers: BarrierFC;
  };
}

export interface MapData {
  segments: SegmentFC;
  barriers: BarrierFC;
}

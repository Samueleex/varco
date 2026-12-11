// Unico punto di contatto con il backend.
// Oggi chiama direttamente le funzioni RPC di Supabase con la chiave publishable (sola lettura).
// Quando backend/api/ sarà pronto basta cambiare queste due funzioni.
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { tr } from "./i18n";
import type { LngLat, MapData, Profile, RouteResult } from "./types";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_KEY;

export const backendConfigured = Boolean(url && key);

let client: SupabaseClient | null = null;
function supabase(): SupabaseClient {
  if (!url || !key) {
    throw new Error(tr().backendMissingApi);
  }
  if (!client) client = createClient(url, key, { auth: { persistSession: false } });
  return client;
}

// Il database interrompe le richieste troppo lunghe (statement timeout, codice 57014). Capita
// soprattutto alla prima richiesta dopo una pausa, quando i dati non sono ancora in memoria: la
// seconda di solito è veloce, quindi per il percorso riproviamo una volta prima di arrenderci.
const TIMEOUT = "57014";

function failure(error: { code?: string; message: string }) {
  return new Error(
    error.code === TIMEOUT ? tr().serverTimeout : error.message
  );
}

export async function getRoute(start: LngLat, end: LngLat, profile: Profile): Promise<RouteResult> {
  const args = { start_lon: start[0], start_lat: start[1], end_lon: end[0], end_lat: end[1], profile };
  let { data, error } = await supabase().rpc("accessible_route", args);
  if (error?.code === TIMEOUT) ({ data, error } = await supabase().rpc("accessible_route", args));
  if (error) throw failure(error);
  return data as RouteResult;
}

export async function getMapData(
  bbox: [number, number, number, number],
  signal?: AbortSignal
): Promise<MapData> {
  let q = supabase().rpc("map_data", {
    min_lon: bbox[0],
    min_lat: bbox[1],
    max_lon: bbox[2],
    max_lat: bbox[3],
  });
  if (signal) q = q.abortSignal(signal);
  const { data, error } = await q;
  if (error) throw failure(error);
  return data as MapData;
}

/**
 * Label Radio (docs/record-labels.md, sections 3 and 5): a radio from a
 * record label's sound and styles, offered only for a label of one sound.
 *
 * The gate: enough analysed tracks, and those tracks close together in sound
 * (mean cosine distance of their embeddings to their centroid). On the dev
 * library the labels of one sound sat at 0.12–0.16 (Lofi Records, DAYS like
 * NIGHTS, Good Looking Records, Liquicity, Deadbeats), labels with a clear
 * lean at 0.20–0.25 (Anjunabeats, Ultra Records, mau5trap), and the majors
 * at 0.25 and up (Sony BMG 0.27, Columbia 0.35, Sony Music 0.37). With a
 * genre or style filter the gate looks at the filtered tracks, so Columbia's
 * Drum n Bass has a radio while Columbia doesn't.
 */
import type { Pool } from 'pg';
import { initDB } from '../database';
import { labelMembership, type LabelFilter } from '../database/labels';
import { christmasExclusionSql } from '../utils/seasonalFilter';
import { MUSIC_ONLY_SQL } from './candidatePool.service';
import { conceptStyles } from './aiPlaylistScore.service';
import { scoredMix, versionKey } from './scoredMix.service';
import { artistRadioLength } from './smartHub.service';
import { getLabelStyleProfile } from './browse.service';
import { genrePath } from './genreTaxonomy/paths';

/** At least this many analysed tracks; artist radio asks for 3, a label is a looser group. */
export const LABEL_RADIO_MIN_ANALYSED = 5;
/** Mean cosine distance to the label's centroid, at most. */
export const LABEL_RADIO_MAX_SPREAD = 0.25;
/** Radio tracks up to 20 minutes, as artist radio. */
const RADIO_MAX_SECONDS = 1200;

export interface LabelRadioGate { available: boolean; analysed: number; spread: number | null }

const GATE_CACHE_MS = 5 * 60_000;
const gateCache = new Map<string, { value: LabelRadioGate; at: number }>();
const filterKey = (labelId: string, filter?: LabelFilter | null) =>
  `${labelId}|${filter?.styleId ?? ''}|${filter?.genre ?? ''}`;

/** The rule, apart from the query: enough analysed tracks, close enough together. */
export function labelRadioAvailable(analysed: number, spread: number | null): boolean {
  return analysed >= LABEL_RADIO_MIN_ANALYSED && spread !== null && spread <= LABEL_RADIO_MAX_SPREAD;
}

/** Whether a label (narrowed by a filter) has a radio. One query, kept 5 minutes; 60 ms for Sony Music's 2,600 tracks. */
export async function labelRadioGate(labelId: string, filter?: LabelFilter | null, db?: Pool): Promise<LabelRadioGate> {
  const key = filterKey(labelId, filter);
  const hit = gateCache.get(key);
  if (hit && Date.now() - hit.at < GATE_CACHE_MS) return hit.value;
  const pool = db ?? await initDB();
  const params: unknown[] = [];
  const members = labelMembership(labelId, params, filter);
  const row = (await pool.query(`
    WITH m AS (
      SELECT tf.embedding_vector AS e FROM (${members}) t
      JOIN track_features tf ON tf.track_id = t.id
      WHERE tf.embedding_vector IS NOT NULL AND tf.is_simulated = FALSE
    ), c AS (SELECT avg(e) AS centroid, count(*)::int AS n FROM m)
    SELECT c.n, (SELECT avg(m.e <=> c.centroid) FROM m) AS spread FROM c`, params)).rows[0];
  const analysed = Number(row?.n ?? 0);
  const spread = row?.spread === null || row?.spread === undefined ? null : Number(row.spread);
  const value = { available: labelRadioAvailable(analysed, spread), analysed, spread };
  gateCache.set(key, { value, at: Date.now() });
  return value;
}

/** Spreads `own` through the list at even steps, starting with one (as artist radio). */
export function interleave<T>(own: T[], others: T[]): T[] {
  const total = own.length + others.length;
  const out: T[] = [];
  let o = 0;
  let k = 0;
  for (let i = 0; i < total; i++) {
    const ownSlot = o < own.length && i >= Math.floor((o * total) / own.length);
    if (ownSlot || k >= others.length) out.push(own[o++]);
    else out.push(others[k++]);
  }
  return out;
}

/**
 * The radio's target styles: the label's strongest styles (up to four),
 * then the genre of the strongest, as artist radio takes an artist's.
 */
export function labelRadioPaths(entries: Array<{ genre: string; style: string | null; share: number }>): string[] {
  const styles = entries.filter(e => e.style).sort((a, b) => b.share - a.share).slice(0, 4);
  const genres = entries.filter(e => !e.style).sort((a, b) => b.share - a.share);
  const paths = styles.map(e => genrePath(e.genre, e.style));
  const lead = styles[0]?.genre ?? genres[0]?.genre;
  if (lead) paths.push(genrePath(lead));
  return [...new Set(paths)];
}

/**
 * A Label Radio's track ids: some of the label's own tracks (13 %, at least
 * 3; one version of each song, most played first with some chance), spread
 * through the radio, and the rest from the scored mix around the label's
 * sound (the centroid of a random sample of its analysed tracks) and its
 * strongest styles, from any label. Each request samples and jitters
 * differently, so the radio changes.
 */
export async function labelRadioTrackIds(userId: string, labelId: string, name: string, filter?: LabelFilter | null, limit?: number): Promise<string[]> {
  const db = await initDB();
  const length = limit ?? await artistRadioLength();
  const ownCount = Math.min(length, Math.max(3, Math.round(length * 0.13)));

  const ownParams: unknown[] = [userId];
  const ownMembers = labelMembership(labelId, ownParams, filter);
  const ownRes = await db.query(`
    SELECT t.id, t.title, t.artist
    FROM (${ownMembers}) t
    LEFT JOIN user_playback_stats ups ON ups.track_id = t.id AND ups.user_id = $1
    WHERE t.duration BETWEEN 60 AND ${RADIO_MAX_SECONDS} AND ${MUSIC_ONLY_SQL} ${christmasExclusionSql('t')}
    ORDER BY COALESCE(ups.play_count, 0) DESC, random()
    LIMIT 60`, ownParams);
  const songs = new Set<string>();
  const own = (ownRes.rows as any[])
    .map((row, i) => ({ row, key: Math.random() / Math.sqrt(i + 1) }))
    .sort((a, b) => b.key - a.key)
    .map(({ row }) => row)
    .filter((row) => { const k = versionKey(row); if (songs.has(k)) return false; songs.add(k); return true; })
    .slice(0, ownCount);

  // The sound: a random sample of the label's analysed tracks, averaged.
  const soundParams: unknown[] = [];
  const soundMembers = labelMembership(labelId, soundParams, filter);
  const sound = (await db.query(`
    SELECT avg(s.a)::text AS acoustic, avg(s.e)::text AS embedding FROM (
      SELECT tf.acoustic_vector_8d AS a, tf.embedding_vector AS e
      FROM (${soundMembers}) t JOIN track_features tf ON tf.track_id = t.id
      WHERE tf.acoustic_vector_8d IS NOT NULL AND tf.is_simulated = FALSE
      ORDER BY random() LIMIT 24) s`, soundParams)).rows[0];
  if (!sound?.acoustic) return own.map((row: any) => String(row.id));

  const profile = await getLabelStyleProfile(db, labelId, filter);
  const paths = labelRadioPaths(profile.entries);
  const styles = paths.length ? await conceptStyles(db, paths, 0, 1) : null;
  const others = await scoredMix({
    userId,
    length: length - own.length,
    sound: { vectorStr: sound.acoustic, embeddingStr: sound.embedding ?? null, effnetWeight: 0.55 },
    styles,
    cohesion: 0.5,
    discovery: 0.45,
    artistSpread: 0.55,
    freshness: 0.6,
    maxSeconds: RADIO_MAX_SECONDS,
    excludeIds: own.map((row: any) => String(row.id)),
    label: `${name} Radio`,
  });
  return interleave(own.map((row: any) => String(row.id)), others.map((row: any) => String(row.id)));
}

/** "Liquicity Radio", "Columbia · Drum n Bass Radio". */
export function labelRadioTitle(name: string, filter?: { genre: string; style: string | null } | null): string {
  const narrowed = filter ? filter.style ?? filter.genre : null;
  return narrowed ? `${name} · ${narrowed} Radio` : `${name} Radio`;
}

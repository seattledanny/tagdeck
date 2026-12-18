import { describe, expect, it } from "vitest";
import {
  CANONICAL_TAGS,
  getAllTags,
  getInspirationPlaylists,
  getPlaylistsByTag,
} from "./inspiration-board";

describe("getAllTags", () => {
  it("returns the canonical tag set", () => {
    expect(getAllTags()).toEqual([...CANONICAL_TAGS]);
  });
});

describe("getPlaylistsByTag", () => {
  it("filters playlists by a single tag", () => {
    const weddingPlaylists = getPlaylistsByTag("wedding");
    expect(weddingPlaylists.length).toBeGreaterThan(0);
    for (const p of weddingPlaylists) {
      expect(p.tags).toContain("wedding");
    }
  });

  it("returns empty array for unknown tag", () => {
    expect(getPlaylistsByTag("not-a-real-tag")).toEqual([]);
  });
});

describe("playlist data integrity", () => {
  const playlists = getInspirationPlaylists();

  it("ships 12-16 starter playlists", () => {
    expect(playlists.length).toBeGreaterThanOrEqual(12);
    expect(playlists.length).toBeLessThanOrEqual(16);
  });

  it("every playlist has a valid Spotify URL format", () => {
    const urlRe = /^https:\/\/open\.spotify\.com\/playlist\/[a-zA-Z0-9]+/;
    for (const p of playlists) {
      expect(p.spotify_url, `bad URL on ${p.id}`).toMatch(urlRe);
    }
  });

  it("every playlist's tags are a subset of the canonical tag set", () => {
    const canonical = new Set<string>(CANONICAL_TAGS);
    for (const p of playlists) {
      for (const tag of p.tags) {
        expect(
          canonical.has(tag),
          `${p.id} has non-canonical tag "${tag}"`,
        ).toBe(true);
      }
    }
  });

  it("has no duplicate ids", () => {
    const ids = playlists.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("every playlist has a non-empty name, description, and curator", () => {
    for (const p of playlists) {
      expect(p.name.trim().length, `empty name on ${p.id}`).toBeGreaterThan(0);
      expect(
        p.description.trim().length,
        `empty description on ${p.id}`,
      ).toBeGreaterThan(0);
      expect(
        p.curator.trim().length,
        `empty curator on ${p.id}`,
      ).toBeGreaterThan(0);
      expect(p.tags.length, `no tags on ${p.id}`).toBeGreaterThan(0);
    }
  });
});

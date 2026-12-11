import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '.', getVersion: () => '0.0.0' } }))

const { pruneMatchHistoryForLocalOnly } = await import('../../src/main/services/match-history/local-match-history-service.ts')

const player = (puuid: string, isCurrentUser = false) => ({
  playerKey: `NA1:${puuid}`, puuid, platformId: 'NA1', gameName: puuid, tagLine: 'NA1', summonerId: null,
  isCurrentUser, firstSeenAt: 1, lastSeenAt: 1, historyCollectedAt: null, lastHistoryScanAt: null, collectionSource: null,
})
const game = (id: number, puuids: string[]) => ({
  gameKey: `NA1:${id}`, platformId: 'NA1', gameId: id, participants: puuids.map(puuid => ({ puuid })),
})
const makeData = (players: any[], games: any[]) => ({
  schemaVersion: 2, updatedAt: 0, installationId: 'x', activePlatformId: 'NA1', currentPlayerKey: 'NA1:me',
  players: Object.fromEntries(players.map(p => [p.playerKey, p])),
  games: Object.fromEntries(games.map(g => [g.gameKey, g])),
  uploadOutbox: { a: {}, b: {} }, uploadedGameTombstones: { c: {} },
}) as any

describe('pruneMatchHistoryForLocalOnly', () => {
  it('keeps only games the local account played and drops the upload queue', () => {
    const data = makeData(
      [player('me', true), player('mate'), player('stranger')],
      [game(1, ['me', 'mate']), game(2, ['mate', 'stranger']), game(3, ['stranger'])],
    )
    expect(pruneMatchHistoryForLocalOnly(data)).toEqual({ removedGames: 2, removedPlayers: 1, removedOutboxEntries: 2 })
    expect(Object.keys(data.games)).toEqual(['NA1:1'])
    expect(Object.keys(data.players).sort()).toEqual(['NA1:mate', 'NA1:me'])
    expect(data.uploadOutbox).toEqual({})
    expect(data.uploadedGameTombstones).toEqual({})
  })

  it('does not delete games before the local account is known', () => {
    const data = makeData([player('mate')], [game(2, ['mate'])])
    expect(pruneMatchHistoryForLocalOnly(data).removedGames).toBe(0)
    expect(Object.keys(data.games)).toHaveLength(1)
  })
})

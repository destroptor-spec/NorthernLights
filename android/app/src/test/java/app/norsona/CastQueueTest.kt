package app.norsona

import org.junit.Assert.*
import org.junit.Test

class CastQueueTest {
    private val tracks = List(48) { Track("same-recording", "Title", "Artist", "Album", entryId = "e$it") }

    @Test fun fixedAacStreamsHaveNoTokenAndEscapePathSegments() {
        for (quality in listOf("auto", "source", "128k", "unknown")) {
            assertEquals("https://server/api/stream/a%2Fb%2B%3D/playlist.m3u8?quality=128k&codec=aac",
                CastQueue.stream("https://server", "a/b+=", quality))
        }
        for (quality in listOf("64k", "160k", "320k")) assertEquals(quality, CastQueue.quality(quality))
        assertEquals("audio/mp4", CastQueue.directMime("MP4/M4A"))
        assertEquals("audio/flac", CastQueue.directMime("FLAC"))
    }

    @Test fun theReceiverMustBeAbleToReachTheOrigin() {
        for (bad in listOf("http://server", "https://127.0.0.1:3001", "https://[::1]", "https://dev.localhost", "https://localhost.")) {
            assertFalse(bad, CastQueue.reachableOrigin(bad))
        }
        assertTrue(CastQueue.reachableOrigin("https://music.example:3001"))
    }

    @Test fun repeatedSongsUseTheirOwnEntryAndWrapOnlyForRepeatAll() {
        assertEquals(tracks.takeLast(2), CastQueue.window(tracks, "e46", "none"))
        assertEquals(tracks.takeLast(2) + tracks.take(28), CastQueue.window(tracks, "e46", "all"))
        assertEquals(tracks.take(30), CastQueue.window(tracks, "e0", "one"))
        assertTrue(CastQueue.window(tracks, "removed", "all").isEmpty())
    }

    @Test fun editsPreserveTheCurrentItemAndRejectPartialOrMismatchedStatus() {
        val window = listOf("e0", "e1", "e2", "e3")
        val ids = listOf(22, 23, 24, 25)
        val new = listOf(tracks[1], tracks[3], tracks[2])
        assertNull(CastQueue.edit(window, ids.drop(1), 23, new))
        assertNull(CastQueue.edit(window, ids, 24, new))
        assertNull(CastQueue.edit(window, ids, 99, new))
        assertEquals(CastQueue.Edit(listOf(24, 25), new.drop(1)), CastQueue.edit(window, ids, 23, new))
        assertEquals(CastQueue.Edit(emptyList(), new.drop(1)), CastQueue.edit(window.take(2), ids.take(2), 23, new))
    }

    @Test fun topUpIsBoundedAndKeepsPreviousTracks() {
        val loaded = tracks.take(30).map { it.entryId }
        val ids = (100..129).toList()
        val edit = CastQueue.edit(loaded, ids, 125, tracks.drop(25))!!
        assertEquals((100..114).toList(), edit.remove)
        assertEquals(tracks.drop(30), edit.append)
        assertTrue(CastQueue.edit(loaded, ids, 120, tracks.drop(20))!!.append.isEmpty())
    }

    @Test fun neverGuessFromItemIdsDuringALoadOrWithAPartialQueue() {
        val entries = listOf("first", "second")
        val ids = intArrayOf(31, 32)
        assertNull(CastQueue.inferEntry(entries, ids, 32, changing = true))
        assertNull(CastQueue.inferEntry(entries, intArrayOf(32), 32, changing = false))
        assertNull(CastQueue.inferEntry(entries, ids, 29, changing = false))
        assertEquals("second", CastQueue.inferEntry(entries, ids, 32, changing = false))
    }

    @Test fun nextAndPreviousStopAtTheEndsUnlessTheQueueRepeats() {
        assertEquals("e1", CastQueue.neighbour(tracks, "e0", 1, false)?.entryId)
        assertNull(CastQueue.neighbour(tracks, "e0", -1, false))
        assertNull(CastQueue.neighbour(tracks, "e47", 1, false))
        assertEquals("e0", CastQueue.neighbour(tracks, "e47", 1, true)?.entryId)
        assertEquals("e47", CastQueue.neighbour(tracks, "e0", -1, true)?.entryId)
        assertNull(CastQueue.neighbour(tracks, "gone", 1, true))
    }

    @Test fun thePositionCountsOnBetweenReportsAndHoldsWhilePaused() {
        var now = 1_000L
        val clock = PlayClock { now }
        clock.set(42_000, running = true)
        now += 4_500
        assertEquals(46_500, clock.read(180_000))
        clock.set(clock.read(180_000), running = false) // Pause
        now += 60_000
        assertEquals(46_500, clock.read(180_000))
        clock.set(179_000, running = true)
        now += 5_000
        assertEquals(180_000, clock.read(180_000))
        assertEquals(184_000, clock.read(0)) // length not known yet
    }
}

package app.aurora.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ServerAddressTest {
    private fun of(typed: String, http: Boolean = false) = ServerAddress.of(typed, http)

    @Test fun `a bare name is https`() = assertEquals("https://music.example.com", of(" Music.Example.com "))
    @Test fun `a copied page address becomes the server`() = assertEquals("https://music.example.com", of("https://music.example.com/library/albums?a=1"))
    @Test fun `the usual port is left out, others stay`() {
        assertEquals("https://music.example.com", of("https://music.example.com:443"))
        assertEquals("https://music.example.com:8443", of("music.example.com:8443"))
    }
    @Test fun `plain http only in debug builds`() {
        assertNull(of("http://127.0.0.1:3192"))
        assertEquals("http://127.0.0.1:3192", of("http://127.0.0.1:3192", http = true))
    }
    @Test fun `nonsense is refused`() {
        assertNull(of(""))
        assertNull(of("my music"))
        assertNull(of("javascript://alert"))
        assertNull(of("user@evil.com"))
    }
}

package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.ui.viewer.MdAlign
import gg.rooftop.Rooftop.ui.viewer.MdBlock
import gg.rooftop.Rooftop.ui.viewer.MdInline
import gg.rooftop.Rooftop.ui.viewer.isMarkdownFile
import gg.rooftop.Rooftop.ui.viewer.parseMarkdownDoc
import gg.rooftop.Rooftop.ui.viewer.safeMarkdownHref
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownDocTest {
    @Test
    fun detectsMarkdownAndSanitizesHref() {
        assertTrue(isMarkdownFile("README.md", "text/plain"))
        assertTrue(isMarkdownFile("guide.MARKDOWN", ""))
        assertTrue(isMarkdownFile("notes.txt", "text/markdown; charset=utf-8"))
        assertFalse(isMarkdownFile("notes.txt", "text/plain"))
        assertFalse(isMarkdownFile("readme.md.txt", "text/plain"))

        assertEquals("https://rooftop.gg", safeMarkdownHref("https://rooftop.gg"))
        assertEquals("mailto:hello@rooftop.gg", safeMarkdownHref("mailto:hello@rooftop.gg"))
        assertNull(safeMarkdownHref("javascript:alert(1)"))
        assertNull(safeMarkdownHref("data:text/html,<script>alert(1)</script>"))
        assertNull(safeMarkdownHref("file:///etc/passwd"))
    }

    @Test
    fun parsesMarkdownBlocksAndBlocksXss() {
        val md = """
            # Rooftop Guide

            こんにちは **太字** と *斜体* と ~~取消~~ と `code`。

            ```kotlin
            val x = "**raw**"
            ```

            - [x] Done
            - [ ] Open

            | Platform | Status |
            |---|:---:|
            | Android | **Ready** |

            <script>alert(1)</script> [ok](https://rooftop.gg) [bad](javascript:alert(1)) ![pic](https://evil.test/a.png)
        """.trimIndent()

        val blocks = parseMarkdownDoc(md)
        assertEquals(6, blocks.size)
        assertEquals(MdBlock.Heading(1, listOf(MdInline.Text("Rooftop Guide"))), blocks[0])
        assertEquals(MdBlock.Code("kotlin", "val x = \"**raw**\""), blocks[2])
        val list = blocks[3] as MdBlock.BulletList
        assertFalse(list.ordered)
        assertEquals(listOf(true, false), list.items.map { it.checked })
        val table = blocks[4] as MdBlock.Table
        assertEquals(listOf(MdAlign.LEFT, MdAlign.CENTER), table.align)
        val para = blocks[5] as MdBlock.Paragraph
        assertTrue(para.children.contains(MdInline.Link("ok", "https://rooftop.gg")))
        assertTrue(para.children.contains(MdInline.Image("pic")))
        assertFalse(para.children.any { it is MdInline.Link && it.href.startsWith("javascript:", ignoreCase = true) })
    }
}

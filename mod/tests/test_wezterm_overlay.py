import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "bin"))

import iterm_overlay  # noqa: E402
import wezterm_overlay  # noqa: E402


class Cells(unittest.TestCase):
    def test_wide_characters_take_two_cells(self):
        self.assertEqual(wezterm_overlay.split_cells("a一b"), ["a", "一", "", "b"])

    def test_combining_marks_join_the_cell_before(self):
        self.assertEqual(wezterm_overlay.split_cells("éx"), ["é", "x"])


class Contents(unittest.TestCase):
    def test_blank_cells_where_an_image_was_drawn_are_image_cells(self):
        contents = wezterm_overlay.Contents("⣿⣿   \nabc\n", 3, [(0, 2, 2, 2)])
        line = contents.line(0)

        self.assertEqual(contents.number_of_lines, 3)
        self.assertFalse(iterm_overlay.is_image(line, 1))  # outside the rectangle
        self.assertTrue(iterm_overlay.is_image(line, 2))
        self.assertTrue(iterm_overlay.is_image(line, 3))
        # Painted again by the program: text, so no image.
        self.assertFalse(iterm_overlay.is_image(contents.line(1), 2))
        # Past the end of a trimmed line, in the rectangle: blank, so image.
        self.assertTrue(iterm_overlay.is_image(wezterm_overlay.Contents("", 3, [(2, 0, 1, 4)]).line(2), 3))


class Sequence(unittest.TestCase):
    def test_erases_then_draws_one_file_sequence_and_restores_the_cursor(self):
        data = wezterm_overlay.sequence(4, 2, 3, 2, b"PNG").decode()

        self.assertTrue(data.startswith("\x1b7\x1b[0m"))
        self.assertIn("\x1b[5;3H\x1b[3X\x1b[6;3H\x1b[3X", data)
        self.assertIn("\x1b]1337;File=inline=1;size=3;width=3;height=2;", data)
        self.assertNotIn("MultipartFile", data)
        self.assertTrue(data.endswith("\x07\x1b8"))


class Watcher(unittest.TestCase):
    def test_a_draw_remembers_its_rectangle_and_replaces_an_older_one(self):
        class Fake(wezterm_overlay.Pane):
            pass

        pane = Fake("1")
        pane.drawn = [(0, 0, 2, 2), (10, 0, 1, 1)]
        watcher = wezterm_overlay.WeztermWatcher(pane, iterm_overlay.Overlays(), lambda delay=0: None)
        watcher.encode(1, 1, 3, 3, b"x")

        self.assertEqual(pane.drawn, [(10, 0, 1, 1), (1, 1, 3, 3)])

    def test_an_image_carries_the_rows_it_goes_on_as_they_were_read(self):
        pane = wezterm_overlay.Pane("1")
        pane.text = "zero\none \u28ff\ntwo"
        watcher = wezterm_overlay.WeztermWatcher(pane, iterm_overlay.Overlays(), lambda delay=0: None)
        post = watcher.encode(1, 0, 3, 3, b"x")

        self.assertEqual(post.expect, [(1, "one \u28ff"), (2, "two"), (3, "")])
        self.assertEqual(post.encode(), "3\n1\tone \u28ff\n2\ttwo\n3\t\n".encode() + post.data)

    def test_no_wait_for_a_still_screen_when_the_wezterm_side_checks_rows(self):
        pane = wezterm_overlay.Pane("1")
        watcher = wezterm_overlay.WeztermWatcher(pane, iterm_overlay.Overlays(), lambda delay=0: None)
        watcher.screen_changed()
        now = time.monotonic()

        self.assertGreater(watcher.wait_needed(now, now), 0)
        pane.checks = True
        self.assertEqual(watcher.wait_needed(now, now), 0)


class Inbox(unittest.TestCase):
    def test_made_private_and_refused_when_others_can_use_it(self):
        with tempfile.TemporaryDirectory() as root:
            path = os.path.join(root, "inbox")
            wezterm_overlay.make_inbox(path)
            self.assertEqual(os.stat(path).st_mode & 0o777, 0o700)
            os.chmod(path, 0o755)

            with self.assertRaises(RuntimeError):
                wezterm_overlay.make_inbox(path)

    def test_alive_only_with_a_fresh_heartbeat(self):
        with tempfile.TemporaryDirectory() as path:
            self.assertFalse(wezterm_overlay.is_alive(path))
            open(os.path.join(path, "alive"), "w").close()
            self.assertTrue(wezterm_overlay.is_alive(path))
            self.assertFalse(wezterm_overlay.is_alive(path, now=time.time() + 60))

    def test_a_post_is_one_whole_file_named_for_the_pane_in_order(self):
        with tempfile.TemporaryDirectory() as path:
            wezterm_overlay.post(path, "7", 2, b"two")
            wezterm_overlay.post(path, "7", 10, b"ten")
            names = sorted(name for name in os.listdir(path))

            self.assertEqual(names, ["7-0000000000000002.osc", "7-0000000000000010.osc"])
            self.assertEqual(open(os.path.join(path, names[1]), "rb").read(), b"ten")

    def test_the_version_of_the_wezterm_side_follows_its_heartbeat(self):
        with tempfile.TemporaryDirectory() as path:
            self.assertEqual(wezterm_overlay.side_version(path), 1)
            wezterm_overlay.post_text(os.path.join(path, "alive"), "1796645000")
            self.assertEqual(wezterm_overlay.side_version(path), 1)
            wezterm_overlay.post_text(os.path.join(path, "alive"), "1796645000 2")
            self.assertEqual(wezterm_overlay.side_version(path), 2)

    def test_a_side_that_checks_gets_a_draw_file_and_an_older_one_the_bare_sequence(self):
        import asyncio

        with tempfile.TemporaryDirectory() as path:
            pane = wezterm_overlay.Pane("5", inbox=path)
            post = wezterm_overlay.Post(b"\x1b]1337;File=x\x07", [(0, "box")])

            asyncio.run(pane.async_inject(post))
            pane.checks = True
            asyncio.run(pane.async_inject(post))
            names = sorted(os.listdir(path))

            self.assertEqual([name.rsplit(".", 1)[1] for name in names], ["osc", "draw"])
            self.assertEqual(open(os.path.join(path, names[0]), "rb").read(), post.data)
            self.assertEqual(open(os.path.join(path, names[1]), "rb").read(), b"1\n0\tbox\n" + post.data)

    def test_waits_while_a_posted_image_is_in_the_inbox(self):
        with tempfile.TemporaryDirectory() as path:
            pane = wezterm_overlay.Pane("3", inbox=path)
            first = wezterm_overlay.post(path, "3", 1, b"x")
            pane.pending.append((first, time.monotonic()))
            self.assertTrue(pane.waiting())
            os.remove(first)  # WezTerm picked it up
            self.assertFalse(pane.waiting())


class Screen(unittest.TestCase):
    def test_reads_the_screen_that_the_wezterm_side_wrote(self):
        with tempfile.TemporaryDirectory() as path:
            pane = wezterm_overlay.Pane("4", inbox=path)
            self.assertFalse(pane.read_screen())

            pane.watch(now=1000)
            self.assertEqual(open(os.path.join(path, "4.watch")).read(), "1000\n")

            wezterm_overlay.post_text(os.path.join(path, "4.screen"), "3 20 7\nab\n\u28ff\n")
            self.assertTrue(pane.read_screen())
            self.assertEqual((pane.grid_size.width, pane.grid_size.height, pane.sequence), (20, 3, 7))

            contents = wezterm_overlay.Contents(pane.text, pane.grid_size.height, [])
            self.assertEqual(contents.number_of_lines, 3)
            self.assertEqual(contents.line(1).string, "\u28ff")


if __name__ == "__main__":
    unittest.main()

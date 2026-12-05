import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from companion.companion import (
    action_needs_local_approval, build_file_index, search_user_files, inspect_user_file,
)


class CompanionFileSearchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.home = Path(self.temp.name)
        for folder in ("Desktop", "Documents", "Downloads"):
            (self.home / folder).mkdir(parents=True, exist_ok=True)
        (self.home / "Documents" / "project-notes.txt").write_text("JARVIS supports safe file preview and project summaries.", encoding="utf-8")
        (self.home / "Documents" / "private-token.txt").write_text("should never be indexed", encoding="utf-8")
        (self.home / "Desktop" / "report.csv").write_text("name,value\nalpha,4\nbeta,7\n", encoding="utf-8")
        self.home_patch = patch("companion.companion.Path.home", return_value=self.home)
        self.home_patch.start()
        self.addCleanup(self.home_patch.stop)
        self.addCleanup(self.temp.cleanup)

    def test_filename_search_only_reads_safe_common_folders(self):
        result = search_user_files("project", "all")
        self.assertEqual(result["count"], 1)
        self.assertEqual(result["files"][0]["name"], "project-notes.txt")
        self.assertEqual(result["files"][0]["match_type"], "filename")
        self.assertTrue(all("private-token" not in item["name"] for item in result["files"]))

    def test_opt_in_search_can_find_safe_text_content(self):
        result = search_user_files("safe file preview", "documents", search_contents=True)
        self.assertEqual(result["count"], 1)
        self.assertEqual(result["files"][0]["match_type"], "contents")
        self.assertIn("safe file preview", result["files"][0]["snippet"].lower())

    def test_file_info_returns_text_preview(self):
        path = str(self.home / "Documents" / "project-notes.txt")
        result = inspect_user_file(path)
        self.assertTrue(result["content_preview_available"])
        self.assertIn("project summaries", result["preview"])

    def test_file_info_rejects_paths_outside_approved_roots(self):
        outside = self.home / "outside.txt"
        outside.write_text("not in approved directories", encoding="utf-8")
        with self.assertRaises(ValueError):
            inspect_user_file(str(outside))

    def test_snapshot_index_contains_metadata_but_not_file_contents(self):
        result = build_file_index()
        self.assertGreaterEqual(result["count"], 2)
        entry = next(item for item in result["files"] if item["name"] == "project-notes.txt")
        self.assertIn("path", entry)
        self.assertIn("size_bytes", entry)
        self.assertNotIn("preview", entry)
        self.assertNotIn("snippet", entry)
        self.assertFalse(any("private-token" in item["name"] for item in result["files"]))

    def test_only_read_only_status_and_filename_search_skip_local_approval(self):
        self.assertFalse(action_needs_local_approval("system_info", {}))
        self.assertFalse(action_needs_local_approval("file_search", {"search_contents": False}))
        self.assertTrue(action_needs_local_approval("file_search", {"search_contents": True}))
        self.assertTrue(action_needs_local_approval("file_info", {}))
        self.assertTrue(action_needs_local_approval("mouse_click", {"x": 10, "y": 20}))


if __name__ == "__main__":
    unittest.main()

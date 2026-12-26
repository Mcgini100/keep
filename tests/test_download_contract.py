"""Local yt-dlp contract test; requires yt-dlp on Python's import path.

Uses a synthetic byte fixture, not a real YouTube/Instagram video. Verifies
metadata reuse, header retention and final-path reporting, not media playback.
"""
import http.server
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest


class DownloadContract(unittest.TestCase):
    def test_metadata_reuse_and_final_path(self):
        requests = []
        payload = b'keep-download-contract-fixture' * 100

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                requests.append((self.path, self.headers.get('X-Keep-Test')))
                self.send_response(200)
                self.send_header('Content-Length', str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                info = root / 'info.json'
                output = root / 'output-path.txt'
                info.write_text(json.dumps({
                    'id': 'fixture', 'title': 'Keep fixture', 'ext': 'mp4',
                    'extractor': 'generic', 'extractor_key': 'Generic',
                    'webpage_url': 'https://invalid.example/must-not-be-extracted',
                    'url': f'http://127.0.0.1:{server.server_port}/media.mp4',
                    'http_headers': {'X-Keep-Test': 'retained'},
                    'format_id': 'http', 'vcodec': 'avc1', 'acodec': 'mp4a',
                }))
                result = subprocess.run([
                    sys.executable, '-m', 'yt_dlp', '--ignore-config',
                    '--load-info-json', str(info), '--no-playlist',
                    '--print-to-file', 'after_move:filepath', str(output),
                    '-f', 'bv*+ba/b', '-S', 'vcodec:h264,acodec:m4a',
                    '--restrict-filenames', '--merge-output-format', 'mp4',
                    '--remux-video', 'mp4', '--fixup', 'never',
                    '-o', str(root / '%(title).80B [%(id)s].%(ext)s'),
                ], capture_output=True, text=True, timeout=30)
                self.assertEqual(result.returncode, 0, result.stderr)
                media = Path(output.read_text().strip())
                self.assertEqual(media.parent, root)
                self.assertEqual(media.read_bytes(), payload)
                self.assertEqual(requests, [('/media.mp4', 'retained')])
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def run_ytdlp(self, *args):
        return subprocess.run([sys.executable, '-m', 'yt_dlp', '--ignore-config', *args],
                              capture_output=True, text=True, timeout=60)

    def serve(self, routes):
        """Serves {path: (content type, body)}; anything else is a 404."""
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                kind, body = routes.get(self.path, (None, b''))
                self.send_response(200 if kind else 404)
                self.send_header('Content-Type', kind or 'text/plain')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_HEAD = do_GET

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f'http://127.0.0.1:{server.server_port}'

    def test_post_with_several_videos(self):
        """Each video is its own JSON line with a position that selects it again."""
        base = self.serve({'/post': ('text/html', b'''<html><title>Post</title><body>
            <video src="/one.mp4"></video><video src="/two.mp4"></video></body></html>''')})
        common = ['--no-playlist', '--dump-json', '--ignore-errors']
        found = [json.loads(line) for line in self.run_ytdlp(*common, f'{base}/post').stdout.splitlines()]
        self.assertEqual([v['playlist_index'] for v in found], [1, 2])
        second = [json.loads(line) for line in
                  self.run_ytdlp(*common, '--playlist-items', '2', f'{base}/post').stdout.splitlines()]
        self.assertEqual([v['url'] for v in second], [f'{base}/two.mp4'])

    def test_broken_subtitle_does_not_cost_the_video(self):
        base = self.serve({'/media.mp4': ('video/mp4', b'fixture' * 100)})
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'info.json').write_text(json.dumps({
                'id': 'fixture', 'title': 'Keep fixture', 'ext': 'mp4',
                'extractor': 'generic', 'extractor_key': 'Generic',
                'webpage_url': 'https://invalid.example/', 'url': f'{base}/media.mp4',
                'format_id': 'http', 'vcodec': 'avc1', 'acodec': 'mp4a',
                'subtitles': {'en': [{'url': f'{base}/missing.vtt', 'ext': 'vtt'}]},
            }))
            result = self.run_ytdlp(
                '--load-info-json', str(root / 'info.json'), '--fixup', 'never',
                '--write-subs', '--sub-langs', 'en.*', '--embed-subs', '--ignore-errors',
                '--print-to-file', 'after_move:filepath', str(root / 'path.txt'),
                '-o', str(root / '%(id)s.%(ext)s'))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(Path((root / 'path.txt').read_text().strip()).is_file())


if __name__ == '__main__':
    unittest.main()

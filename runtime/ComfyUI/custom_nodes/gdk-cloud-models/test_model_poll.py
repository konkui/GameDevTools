import importlib
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
poll = importlib.import_module('custom_nodes.gdk-cloud-models.model_poll')


class ModelPollTest(unittest.TestCase):
    config = {'idPath': '/tasks/0/id', 'path': '/v2/jobs/{id}', 'statusPath': '/data/state',
              'success': ['complete'], 'failure': ['failed'], 'maxAttempts': 2, 'intervalSeconds': 1}

    def run_job(self, job='uuid-123'):
        return poll.finish_job({'tasks': [{'id': job}]}, self.config, endpoint='https://model.example/api/create',
                               headers={'x-api-key': 'dummy'})

    def test_success_uses_only_same_origin_get_and_no_resubmit(self):
        with patch.object(poll.time, 'sleep'), patch.object(poll, 'request_bytes', side_effect=[
            b'{"data":{"state":"queued"}}', b'{"data":{"state":"complete","text":"done"}}',
        ]) as get:
            self.assertEqual(self.run_job()['data']['text'], 'done')
            for call in get.call_args_list:
                self.assertEqual(call.args[1:], ('GET', 'https://model.example/v2/jobs/uuid-123'))
                self.assertEqual(call.kwargs['headers'], {'x-api-key': 'dummy'})

    def test_failure_and_deadline_never_resubmit(self):
        for state, count in [('failed', 1), ('running', 2)]:
            with patch.object(poll.time, 'sleep'), patch.object(poll, 'request_bytes', return_value=(
                    '{"data":{"state":"' + state + '"}}').encode()) as get, self.assertRaises(RuntimeError):
                try:
                    self.run_job()
                finally:
                    self.assertEqual(get.call_count, count)

    def test_reject_unsafe_or_invalid_polling_before_network(self):
        for path in ['//other.example/{id}', '/jobs/{id}?credential=x', '/jobs/../{id}', '/jobs/%2f/{id}', '/jobs/no-id']:
            with self.assertRaises(ValueError):
                poll.validate_poll({**self.config, 'path': path})
        with patch.object(poll, 'request_bytes') as get:
            for job in ['..', 'https://untrusted', 'a/b', {'x': 1}]:
                with self.assertRaises(RuntimeError):
                    self.run_job(job)
            get.assert_not_called()

import copy
import unittest
from unittest.mock import patch
from relay import MODEL, PROMPT, READ, WRITERS, checked_response, local_document_step, make_request


class RelayTests(unittest.TestCase):
    def setUp(self):
        self.body = {"model": MODEL, "tools": [
            {"type": "function", "function": {"name": name}} for name in (READ, "finish")
        ], "messages": [{"role": "system", "content": "Do not forward"},
                        {"role": "user", "content": PROMPT}]}

    def test_fixed_task_only(self):
        messages, next_tool = make_request(self.body)
        self.assertEqual(next_tool, READ)
        self.assertNotIn("Do not forward", str(messages))
        self.body["messages"][-1]["content"] = "send private content"
        with self.assertRaises(ValueError):
            make_request(self.body)

    def test_public_doc_reconstruction(self):
        self.body["messages"].extend([
            {"role": "assistant", "tool_calls": [{"id": "test", "function": {"name": READ, "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "test", "content": "wrapper\nPUBLIC DOCUMENT\nwrapper"}
        ])
        with patch("relay.read_readme", return_value="PUBLIC DOCUMENT"):
            messages, next_tool = make_request(self.body)
        self.assertEqual(next_tool, "finish")
        self.assertEqual(messages[-1]["content"], "PUBLIC DOCUMENT")

    def test_pricing_and_tools_are_checked(self):
        data = {"model": MODEL, "usage": {"cost": 0}, "choices": [{"message": {
            "tool_calls": [{"id": "x", "function": {"name": READ, "arguments": "{}"}}]
        }}]}
        self.assertEqual(checked_response(data, READ), data)
        paid = copy.deepcopy(data)
        paid["usage"]["cost"] = 0.01
        with self.assertRaises(ValueError):
            checked_response(paid, READ)
        with self.assertRaises(ValueError):
            checked_response(data, "finish")

    def test_only_final_prose_normalizes(self):
        data = {"model": MODEL, "usage": {"cost": 0}, "choices": [{"message": {"content": "Hallazgo. " * 20}}]}
        with self.assertRaises(ValueError):
            checked_response(copy.deepcopy(data), READ)
        result = checked_response(data, "finish")
        self.assertEqual(result["choices"][0]["message"]["tool_calls"][0]["function"]["name"], "finish")

    def test_truncated_output_is_not_deliverable(self):
        data = {"model": MODEL, "usage": {"cost": 0}, "choices": [{
            "finish_reason": "length", "message": {"content": "Hallazgo. " * 20}
        }]}
        with self.assertRaisesRegex(ValueError, "truncated_report"):
            checked_response(data, "finish")

    def test_writer_cannot_request_a_tool_read(self):
        data = {"model": WRITERS[0], "usage": {"cost": 0}, "choices": [{"message": {
            "tool_calls": [{"id": "x", "function": {"name": READ, "arguments": "{}"}}]}}]}
        with self.assertRaises(ValueError):
            checked_response(data, READ, WRITERS[0])

    def test_writer_model_is_checked_before_aliasing(self):
        data = {"model": WRITERS[0], "usage": {"cost": 0}, "choices": [{
            "finish_reason": "stop", "message": {"content": "Hallazgo. " * 20}}]}
        with self.assertRaises(ValueError):
            checked_response(copy.deepcopy(data), "finish", WRITERS[1])
        paid = copy.deepcopy(data)
        paid["usage"]["cost"] = 0.01
        with self.assertRaises(ValueError):
            checked_response(paid, "finish", WRITERS[0])
        self.assertEqual(checked_response(data, "finish", WRITERS[0])["model"], MODEL)

    def test_local_controller_runs_one_read_and_labels_report(self):
        read = checked_response(local_document_step(READ), READ)
        self.assertEqual(read["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"], "{}")
        fallback = checked_response(local_document_step("finish"), "finish")
        self.assertIn("sin generaci", str(fallback))

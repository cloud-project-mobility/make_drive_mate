import json
from datetime import datetime, timezone
from pathlib import Path
import unittest
from unittest.mock import Mock

from dawn_launcher import dispatch


class CycleScheduleTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).parent
        self.template = json.loads((base / "ecs-cycle-schedule.json").read_text())
        self.resources = self.template["Resources"]
        self.source = (base / "dawn_launcher.py").read_text()
        self.producer = json.loads((base / "application.json").read_text())["Resources"]["WeeklyRefresh"]["Properties"]
        self.env = {"QUEUE_URL": "queue", "CLUSTER": "cluster", "REVISION": "task:1", "SG": "sg", "SUBNETS": "a,b"}
        self.sqs, self.ecs = Mock(), Mock()
        self.now = datetime(2026, 11, 24, 18, 5, tzinfo=timezone.utc)
        self.event = {"time": self.now.isoformat()}

    def run_slot(self):
        return dispatch(self.event, self.env, self.sqs, self.ecs, self.now)

    def test_migrate_rules_in_place_to_one_daily_enqueue_and_dawn_queue_check(self):
        self.assertEqual(self.producer["ScheduleExpression"], "cron(0 18 * * ? *)")
        target = self.producer["Targets"][0]["InputTransformer"]
        self.assertEqual(target["InputPathsMap"]["timestamp"], "$.time")
        self.assertEqual(self.template["Parameters"]["EnableSchedule"]["Default"], "DISABLED")
        rule = self.resources["HourlyPoll"]["Properties"]
        self.assertEqual(rule["ScheduleExpression"], "cron(5,25,45 18,19 * * ? *)")
        self.assertNotIn("EcsParameters", rule["Targets"][0])
        self.assertEqual(self.resources["Launcher"]["Properties"]["Code"]["ZipFile"], self.source)
        self.assertNotIn("AWS::ApplicationAutoScaling", json.dumps(self.resources))

    def test_scope_exact_task_revision_and_pass_roles(self):
        policies = self.resources["ScheduleRole"]["Properties"]["Policies"][0]["PolicyDocument"]["Statement"]
        run, passed = policies[:2]
        self.assertEqual(run["Resource"], {"Ref": "CycleTaskDefinitionArn"})
        self.assertEqual(run["Condition"], {"ArnEquals": {"ecs:cluster": {"Ref": "ClusterArn"}}})
        self.assertEqual(passed["Resource"], [{"Ref": "ExecutionRoleArn"}, {"Ref": "CycleTaskRoleArn"}])
        self.assertEqual(self.resources["AllowEvents"]["Properties"]["SourceArn"], {"Fn::GetAtt": ["HourlyPoll", "Arn"]})

    def test_no_work_inflight_pending_or_delayed_does_not_launch(self):
        for ready, active in (("0", "0"), ("1", "1")):
            self.sqs.get_queue_attributes.return_value = {"Attributes": {
                "ApproximateNumberOfMessages": ready, "ApproximateNumberOfMessagesNotVisible": active}}
            self.assertEqual(self.run_slot(), "empty_or_in_flight")
        self.sqs.get_queue_attributes.return_value = {"Attributes": {
            "ApproximateNumberOfMessages": "1", "ApproximateNumberOfMessagesNotVisible": "0"}}
        self.ecs.list_tasks.return_value = {"taskArns": ["pending"]}
        self.assertEqual(self.run_slot(), "worker_active")
        self.now = self.now.replace(minute=20)
        self.assertEqual(self.run_slot(), "expired_or_outside_window")
        self.ecs.run_task.assert_not_called()

    def test_delivery_retry_uses_same_token_in_eligible_slot(self):
        self.sqs.get_queue_attributes.return_value = {"Attributes": {
            "ApproximateNumberOfMessages": "1", "ApproximateNumberOfMessagesNotVisible": "0"}}
        self.ecs.list_tasks.return_value = {"taskArns": []}
        self.sqs.receive_message.return_value = {}
        self.assertEqual(self.run_slot(), "queue_confirmed_empty")
        self.ecs.run_task.assert_not_called()
        self.sqs.receive_message.return_value = {"Messages": [{"MessageId": "fixture"}]}
        self.ecs.run_task.return_value = {"tasks": [{}]}
        self.assertEqual(self.run_slot(), "launched")
        self.assertEqual(self.run_slot(), "launched")
        calls = self.ecs.run_task.call_args_list
        self.assertEqual(calls[0], calls[1])
        self.assertEqual(calls[0].kwargs["count"], 1)
        self.ecs.run_task.return_value = {"failures": [{}]}
        with self.assertRaisesRegex(RuntimeError, "launch_failed"):
            self.run_slot()

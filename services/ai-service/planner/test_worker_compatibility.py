"""
Tests to verify Django planners generate worker-compatible plans.

These tests ensure that both deterministic and AI planners generate plans
that the automation worker can execute without validation errors.

Worker-supported actions: navigate, assert_page_ready, check_runtime_errors
"""

import json
from unittest.mock import MagicMock, patch

from django.test import SimpleTestCase, override_settings

from planner.services import (
    WORKER_SUPPORTED_ACTIONS,
    generate_ai_plan,
    generate_deterministic_plan,
)


class DeterministicPlannerWorkerCompatibilityTests(SimpleTestCase):
    """Test that deterministic planner generates only worker-supported actions."""

    def test_deterministic_plan_contains_only_supported_actions(self):
        """Test that all actions in deterministic plan are worker-supported."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test basic functionality',
            max_steps=5,
        )

        self.assertIsNotNone(plan)
        self.assertIn('steps', plan)
        self.assertGreater(len(plan['steps']), 0)

        for step in plan['steps']:
            with self.subTest(step_number=step['step_number'], action=step['action']):
                self.assertIn(
                    step['action'],
                    WORKER_SUPPORTED_ACTIONS,
                    f"Action '{step['action']}' is not worker-supported",
                )

    def test_deterministic_plan_login_goal_uses_supported_actions(self):
        """Test that login-focused plans use only supported actions."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test login flow and authentication',
            max_steps=5,
        )

        for step in plan['steps']:
            self.assertIn(step['action'], WORKER_SUPPORTED_ACTIONS)

    def test_deterministic_plan_search_goal_uses_supported_actions(self):
        """Test that search-focused plans use only supported actions."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test search functionality',
            max_steps=5,
        )

        for step in plan['steps']:
            self.assertIn(step['action'], WORKER_SUPPORTED_ACTIONS)

    def test_deterministic_plan_form_goal_uses_supported_actions(self):
        """Test that form-focused plans use only supported actions."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test signup form validation',
            max_steps=5,
        )

        for step in plan['steps']:
            self.assertIn(step['action'], WORKER_SUPPORTED_ACTIONS)

    def test_deterministic_plan_respects_max_steps(self):
        """Test that deterministic planner respects max_steps limit."""
        for max_steps in [1, 2, 3, 5, 10]:
            with self.subTest(max_steps=max_steps):
                plan = generate_deterministic_plan(
                    target_url='https://example.com',
                    goal='Test application',
                    max_steps=max_steps,
                )

                self.assertLessEqual(
                    len(plan['steps']),
                    max_steps,
                    f"Plan has {len(plan['steps'])} steps, exceeds max_steps={max_steps}",
                )

    def test_deterministic_plan_field_lengths_within_worker_limits(self):
        """Test that field lengths match worker validation limits."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test application',
            max_steps=5,
        )

        MAX_DESCRIPTION_LENGTH = 500
        MAX_TARGET_LENGTH = 2048
        MAX_EXPECTED_RESULT_LENGTH = 500

        for step in plan['steps']:
            with self.subTest(step_number=step['step_number']):
                self.assertLessEqual(
                    len(step['description']),
                    MAX_DESCRIPTION_LENGTH,
                    f"Description length {len(step['description'])} exceeds {MAX_DESCRIPTION_LENGTH}",
                )
                self.assertLessEqual(
                    len(step['target']),
                    MAX_TARGET_LENGTH,
                    f"Target length {len(step['target'])} exceeds {MAX_TARGET_LENGTH}",
                )
                self.assertLessEqual(
                    len(step['expected_result']),
                    MAX_EXPECTED_RESULT_LENGTH,
                    f"Expected result length {len(step['expected_result'])} exceeds {MAX_EXPECTED_RESULT_LENGTH}",
                )

    def test_deterministic_plan_has_sequential_step_numbers(self):
        """Test that deterministic plans have correct sequential step numbering."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test',
            max_steps=5,
        )

        for idx, step in enumerate(plan['steps'], start=1):
            self.assertEqual(
                step['step_number'],
                idx,
                f"Step {idx} has step_number {step['step_number']}",
            )

    def test_deterministic_plan_all_required_fields_present(self):
        """Test that all steps have required fields."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test',
            max_steps=5,
        )

        required_step_fields = ['step_number', 'action', 'description', 'target', 'expected_result']

        for step in plan['steps']:
            for field in required_step_fields:
                with self.subTest(step_number=step['step_number'], field=field):
                    self.assertIn(field, step)
                    self.assertIsNotNone(step[field])
                    if isinstance(step[field], str):
                        self.assertGreater(len(step[field].strip()), 0)

    def test_deterministic_plan_no_dangerous_patterns_in_target(self):
        """Test that deterministic plans don't generate dangerous targets."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test',
            max_steps=5,
        )

        dangerous_patterns = ['javascript:', '<script', 'eval(', 'onclick=', 'onerror=']

        for step in plan['steps']:
            target_lower = step['target'].lower()
            for pattern in dangerous_patterns:
                with self.subTest(step_number=step['step_number'], pattern=pattern):
                    self.assertNotIn(
                        pattern,
                        target_lower,
                        f"Step {step['step_number']} target contains dangerous pattern: {pattern}",
                    )


class AIPlannerWorkerCompatibilityTests(SimpleTestCase):
    """Test that AI planner with NVIDIA generates worker-compatible plans."""

    @override_settings(
        NVIDIA_API_KEY='test-key',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_ai_plan_with_supported_actions_is_accepted(self, mock_urlopen):
        """Test that AI plans with worker-supported actions pass validation."""
        ai_response = {
            'plan_id': 'plan-ai-test',
            'target_url': 'https://example.com',
            'goal': 'Test application',
            'strategy': 'ai-generated',
            'estimated_steps': 3,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'Navigate to site',
                    'target': 'https://example.com',
                    'expected_result': 'Page loads',
                },
                {
                    'step_number': 2,
                    'action': 'assert_page_ready',
                    'description': 'Verify page is ready',
                    'target': 'main, body',
                    'expected_result': 'Content visible',
                },
                {
                    'step_number': 3,
                    'action': 'check_runtime_errors',
                    'description': 'Check for errors',
                    'target': 'https://example.com',
                    'expected_result': 'No errors',
                },
            ],
            'assertions': ['Page loads successfully'],
        }

        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps({
            'choices': [{'message': {'content': json.dumps(ai_response)}}]
        }).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        plan = generate_ai_plan('https://example.com', 'Test', 5)

        self.assertEqual(plan['strategy'], 'ai-generated')
        for step in plan['steps']:
            self.assertIn(step['action'], WORKER_SUPPORTED_ACTIONS)

    @override_settings(
        NVIDIA_API_KEY='test-key',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_ai_plan_with_unsupported_actions_is_rejected(self, mock_urlopen):
        """Test that AI plans with unsupported actions trigger fallback."""
        ai_response_with_bad_action = {
            'plan_id': 'plan-ai-bad',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 2,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'Navigate',
                    'target': 'https://example.com',
                    'expected_result': 'Loads',
                },
                {
                    'step_number': 2,
                    'action': 'verify_auth_flow',  # NOT SUPPORTED by worker
                    'description': 'Check auth',
                    'target': 'form',
                    'expected_result': 'Form visible',
                },
            ],
        }

        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps({
            'choices': [{'message': {'content': json.dumps(ai_response_with_bad_action)}}]
        }).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        plan = generate_ai_plan('https://example.com', 'Test', 5)

        # Should fall back to deterministic
        self.assertEqual(plan['strategy'], 'deterministic-fallback')
        # Fallback plan should only use supported actions
        for step in plan['steps']:
            self.assertIn(step['action'], WORKER_SUPPORTED_ACTIONS)

    @override_settings(NVIDIA_API_KEY='')
    def test_ai_fallback_plan_uses_only_supported_actions(self):
        """Test that AI planner fallback uses only worker-supported actions."""
        plan = generate_ai_plan('https://example.com', 'Test app', 5)

        self.assertEqual(plan['strategy'], 'deterministic-fallback')
        for step in plan['steps']:
            self.assertIn(step['action'], WORKER_SUPPORTED_ACTIONS)

    @override_settings(
        NVIDIA_API_KEY='test-key',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_ai_plan_field_length_validation(self, mock_urlopen):
        """Test that AI plans with oversized fields are rejected."""
        ai_response = {
            'plan_id': 'plan-ai-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'x' * 501,  # Exceeds 500 char limit
                    'target': 'https://example.com',
                    'expected_result': 'Loads',
                },
            ],
        }

        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps({
            'choices': [{'message': {'content': json.dumps(ai_response)}}]
        }).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        plan = generate_ai_plan('https://example.com', 'Test', 5)

        # Should fall back due to validation failure
        self.assertEqual(plan['strategy'], 'deterministic-fallback')


class WorkerSupportedActionsTests(SimpleTestCase):
    """Test the WORKER_SUPPORTED_ACTIONS constant."""

    def test_worker_supported_actions_exactly_three(self):
        """Test that exactly three actions are worker-supported."""
        self.assertEqual(len(WORKER_SUPPORTED_ACTIONS), 3)

    def test_worker_supported_actions_are_correct(self):
        """Test that worker-supported actions match worker schema."""
        expected = {'navigate', 'assert_page_ready', 'check_runtime_errors'}
        self.assertEqual(WORKER_SUPPORTED_ACTIONS, expected)

    def test_navigate_is_supported(self):
        """Test that navigate action is supported."""
        self.assertIn('navigate', WORKER_SUPPORTED_ACTIONS)

    def test_assert_page_ready_is_supported(self):
        """Test that assert_page_ready action is supported."""
        self.assertIn('assert_page_ready', WORKER_SUPPORTED_ACTIONS)

    def test_check_runtime_errors_is_supported(self):
        """Test that check_runtime_errors action is supported."""
        self.assertIn('check_runtime_errors', WORKER_SUPPORTED_ACTIONS)

    def test_unsupported_actions_not_in_set(self):
        """Test that previously used actions are no longer supported."""
        unsupported_actions = [
            'verify_auth_flow',
            'verify_search_flow',
            'verify_form_validation',
            'inspect_navigation',
            'capture_layout_snapshot',
        ]

        for action in unsupported_actions:
            with self.subTest(action=action):
                self.assertNotIn(action, WORKER_SUPPORTED_ACTIONS)

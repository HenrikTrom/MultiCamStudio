#!/usr/bin/env python3
"""Exercise the real SetBool client against an isolated synthetic camera service."""
import json
import os
import queue
import subprocess
import sys
import threading
import time
import unittest

import rclpy
from rclpy.executors import SingleThreadedExecutor
from std_srvs.srv import SetBool


class CameraControlTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rclpy.init()
        cls.node = rclpy.create_node('test_mccs_camera_service')
        cls.requests = []
        cls.reject = False
        cls.delay = 0

        def handle(request, response):
            cls.requests.append(request.data)
            time.sleep(cls.delay)
            response.success = not cls.reject
            response.message = 'Camera driver refused' if cls.reject else f'Acquisition {request.data}'
            return response

        cls.service_name = f'/test_mccs_{os.getpid()}/camera_control'
        cls.service = cls.node.create_service(SetBool, cls.service_name, handle)
        cls.executor = SingleThreadedExecutor()
        cls.executor.add_node(cls.node)
        cls.thread = threading.Thread(target=cls.executor.spin, daemon=True)
        cls.thread.start()
        cls.script = os.environ.get('ROS_CAMERA_CONTROL_SCRIPT',
            '/opt/mccs/ros2/lib/ros2_multicam_interface/camera_control.py')

    @classmethod
    def tearDownClass(cls):
        cls.executor.shutdown()
        cls.thread.join(timeout=5)
        cls.node.destroy_node()
        rclpy.shutdown()

    def call(self, running, service=None, timeout='3'):
        return subprocess.run([sys.executable, self.script, '--service', service or self.service_name,
            '--running', str(running).lower(), '--timeout', timeout],
            capture_output=True, text=True, timeout=20)

    def test_start_stop_and_rejection(self):
        for running in [True, False]:
            result = self.call(running)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            response = json.loads(result.stdout.split('Response: ', 1)[1])
            self.assertTrue(response['success'])
            self.assertEqual(response['message'], f'Acquisition {running}')
        self.assertEqual(self.requests[-2:], [True, False])
        type(self).reject = True
        try:
            result = self.call(True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('"success": false', result.stdout)
            self.assertIn('Camera driver refused', result.stderr)
        finally:
            type(self).reject = False

    def test_unavailable_service(self):
        result = self.call(True, service='/test_mccs_service_does_not_exist', timeout='0.2')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('unavailable', result.stderr)

    def test_response_timeout(self):
        type(self).delay = 6
        try:
            result = self.call(False, timeout='5')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('did not respond', result.stderr)
        finally:
            type(self).delay = 0

    def test_watch_availability_without_sending_requests(self):
        name = self.service_name + '/availability'
        requests = []
        def handle(request, response):
            requests.append(request.data)
            return response
        service = self.node.create_service(SetBool, name, handle)
        process = subprocess.Popen([sys.executable, self.script, '--service', name, '--watch'],
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        states = queue.Queue()
        def read():
            for line in process.stdout:
                try:
                    states.put(json.loads(line)['available'])
                except (ValueError, KeyError):
                    pass
        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        def wait_for(value):
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                if states.get(timeout=max(0.1, deadline - time.monotonic())) == value:
                    return
            self.fail(f'Service availability did not become {value}')
        try:
            wait_for(True)
            self.assertEqual(requests, [])
            self.node.destroy_service(service)
            service = None
            wait_for(False)
            self.assertEqual(requests, [])
        finally:
            if service is not None:
                self.node.destroy_service(service)
            process.terminate()
            process.wait(timeout=5)
            reader.join(timeout=2)
            process.stdout.close()
            process.stderr.close()


if __name__ == '__main__':
    unittest.main()

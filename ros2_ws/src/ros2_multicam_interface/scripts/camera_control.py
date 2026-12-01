#!/usr/bin/env python3
"""Call the camera acquisition SetBool service with bounded discovery/response waits."""
import argparse
import json
import sys

import rclpy
from std_srvs.srv import SetBool


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--service', required=True)
    parser.add_argument('--running', choices=['true', 'false'])
    parser.add_argument('--watch', action='store_true', help='Report service availability without calling it')
    parser.add_argument('--timeout', type=float, default=10.0)
    args = parser.parse_args()
    if not args.watch and args.running is None:
        parser.error('--running is required unless --watch is used')
    rclpy.init(args=[])
    node = rclpy.create_node('mccs_camera_control')
    try:
        client = node.create_client(SetBool, args.service)
        if args.watch:
            previous = None
            while rclpy.ok():
                available = client.service_is_ready()
                if available != previous:
                    print(json.dumps({'event': 'service_status', 'available': available}), flush=True)
                    previous = available
                rclpy.spin_once(node, timeout_sec=0.5)
            return 0
        print(f'Waiting for {args.service} (std_srvs/srv/SetBool)', flush=True)
        if not client.wait_for_service(timeout_sec=args.timeout):
            raise RuntimeError(f'Camera service {args.service} is unavailable after {args.timeout:g}s')
        request = SetBool.Request()
        request.data = args.running == 'true'
        print(f'Request: data={str(request.data).lower()}', flush=True)
        future = client.call_async(request)
        rclpy.spin_until_future_complete(node, future, timeout_sec=args.timeout)
        if not future.done():
            raise RuntimeError(f'Camera service {args.service} did not respond within {args.timeout:g}s')
        response = future.result()
        if response is None:
            raise RuntimeError('Camera service returned no response')
        print('Response: ' + json.dumps({'success': response.success, 'message': response.message}), flush=True)
        if not response.success:
            raise RuntimeError(response.message or 'Camera service rejected the request')
        return 0
    except Exception as error:
        if args.watch and not rclpy.ok():
            return 0
        print(str(error), file=sys.stderr, flush=True)
        return 1
    finally:
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == '__main__':
    sys.exit(main())

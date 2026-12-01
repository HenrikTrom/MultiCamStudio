"""Shared latest-calibration lookup and clean ROS publisher shutdown."""
import json
from pathlib import Path
import signal


def latest_calibration(data_root):
    index = json.loads((Path(data_root) / 'calibration/latest.json').read_text())
    if index.get('publishers_allowed') is False or index.get('tf_allowed') is False:
        raise ValueError('Calibration publication is blocked after failed quick validation')
    path = index.get('calibration')
    if not path or not Path(path).is_file():
        raise ValueError('No published calibration is available')
    return Path(path)


def spin_publisher(factory, ready):
    import rclpy
    from rclpy.executors import ExternalShutdownException
    from rclpy.signals import SignalHandlerOptions

    # Stop the executor before destroying its context, including on SIGTERM.
    stopping = False
    def request_stop(_signum, _frame):
        nonlocal stopping
        stopping = True
    previous = {sig: signal.signal(sig, request_stop) for sig in (signal.SIGINT, signal.SIGTERM)}
    node = None
    try:
        rclpy.init(signal_handler_options=SignalHandlerOptions.NO)
        node = factory()
        print(json.dumps({'event': 'ready', **ready}), flush=True)
        while not stopping and rclpy.ok():
            rclpy.spin_once(node, timeout_sec=.1)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass
    finally:
        if node is not None:
            node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()
        for sig, handler in previous.items():
            signal.signal(sig, handler)
    return 0

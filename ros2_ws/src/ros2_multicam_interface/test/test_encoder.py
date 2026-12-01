#!/usr/bin/env python3
"""Regression for bounded CPU/GPU previews of full-resolution ROS inputs.

CPU: python3 test_encoder.py
GPU: python3 test_encoder.py --encoder h264_nvenc --channels 8
"""
import argparse
import json
import os
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--encoder', choices=['libx264', 'h264_nvenc', 'hevc_nvenc', 'auto'], default='libx264')
    parser.add_argument('--channels', type=int, default=1)
    args = parser.parse_args()
    binary = os.environ.get('STREAMER_EXECUTABLE',
                            '/opt/mccs/ros2/lib/ros2_multicam_interface/camera_tab_ros2_web_streamer')
    probe = subprocess.run([binary, '--check-encoder', args.encoder, '2048', '1536', str(args.channels)],
                           capture_output=True, text=True, timeout=30)
    assert probe.returncode == 0, probe.stdout + probe.stderr
    result = json.loads(next(line for line in probe.stdout.splitlines() if line.startswith('{')))
    assert result['success'] and (result['width'], result['height']) == (2048, 1536), result
    assert len(result['channels']) == args.channels, result
    for channel in result['channels']:
        assert channel['encoder'] in (['h264_nvenc', 'libx264'] if args.encoder == 'auto' else [args.encoder]), result
        assert (channel['preview_width'], channel['preview_height']) == (960, 720), result
        if args.encoder == 'hevc_nvenc':
            assert channel['codec'].startswith('hvc1.1.'), result
            assert int(channel['codec'].split('.')[3][1:]) == 120, result
        else:
            assert channel['codec'].startswith('avc1.64'), result
            # Only the bounded preview reaches the encoder, even for large input.
            assert int(channel['codec'][-2:], 16) == 42, result
    rejected = subprocess.run([binary, '--check-encoder', args.encoder, '2047', '1536', '1'],
                              capture_output=True, text=True, timeout=10)
    assert rejected.returncode != 0, rejected.stdout
    print(f'PASS: {args.channels} 2048x1536 inputs -> 960x720 HD {args.encoder} previews; matching codec/level; odd dimensions rejected')


if __name__ == '__main__':
    main()

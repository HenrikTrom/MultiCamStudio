
Inspect the logs:

docker compose logs -f multicamstudio


docker compose up -d --no-build --pull never

verify the port
curl -I http://localhost:5173

TODO list: add color calibration routine. (reference flir). also add color settings to flirmulticamera  

convert to image:
docker save my/multicamstudio_12.5.0:latest | gzip > multicamstudio.tar.gz

scp multicamstudio.tar.gz
scp docker-compose.yaml
scp .env

load image:
docker load -i ~/multicamstudio.tar.gz

docker compose up -d --no-build --pull never --force-recreate

In the bug on the other setup we got this:
LOG:

sblaue@bonn:~/Git/MultiCamStudio$ docker compose logs --tail=200 multicamstudio
multicamstudio-1  | MultiCamStudio GUI: http://localhost:5173
multicamstudio-1  | [streamer] Starting ROS 2 preview service
multicamstudio-1  | [streamer] [2026-12-01 15:02:48.507] [info] Requested preview encoder: libx264
multicamstudio-1  | [streamer] [2026-12-01 15:02:48.525] [info] Camera 22205591 subscribes to /grasshopper/camera_22205591/image_raw (sensor_msgs/msg/Image, rgb8)
multicamstudio-1  | [streamer] [2026-12-01 15:02:48.525] [info] Camera 19467044 subscribes to /grasshopper/camera_19467044/image_raw (sensor_msgs/msg/Image, rgb8)
multicamstudio-1  | [streamer] [2026-12-01 15:02:48.526] [info] Open http://HOST:8080 (4 Mbit/s per camera, 30 Hz limit)
sblaue@bonn:~/Git/MultiCamStudio$ docker compose exec -T multicamstudio node -e '
fetch("http://127.0.0.1:" + (process.env.PORT || 5173) + "/api/cameras")
  .then(r => r.json())
  .then(x => console.log(JSON.stringify(x, null, 2)))
'
{
  "cameras": [
    {
      "codec": "avc1.64002A",
      "encoded_frames": 0,
      "encoder": "",
      "encoding": "rgb8",
      "error": "",
      "fps": 30,
      "height": 0,
      "id": "22205591",
      "image_error": "",
      "input_fps": 0,
      "invalid_frames": 0,
      "last_image_age_ms": null,
      "name": "Camera 1",
      "online": false,
      "preview_active": false,
      "publisher_count": 1,
      "ready": false,
      "received_frames": 0,
      "stream": "/api/cameras/0/stream",
      "stream_fps": 0,
      "topic": "/grasshopper/camera_22205591/image_raw",
      "width": 0
    },
    {
      "codec": "avc1.64002A",
      "encoded_frames": 0,
      "encoder": "",
      "encoding": "rgb8",
      "error": "",
      "fps": 30,
      "height": 0,
      "id": "19467044",
      "image_error": "",
      "input_fps": 0,
      "invalid_frames": 0,
      "last_image_age_ms": null,
      "name": "Camera 2",
      "online": false,
      "preview_active": false,
      "publisher_count": 1,
      "ready": false,
      "received_frames": 0,
      "stream": "/api/cameras/1/stream",
      "stream_fps": 0,
      "topic": "/grasshopper/camera_19467044/image_raw",
      "width": 0
    }
  ],
  "configured_cameras": 2,
  "offline_timeout_seconds": 2,
  "online_cameras": 0,
  "rate_window_seconds": 2,
  "streaming": true,
  "streaming_cameras": 0,
  "transport": "fmp4"
}
The interesting behavior is: MCCS shows the ros2 topics in the streamer tab. Also ros2 topic info shows that we are subscribing the image topics. hz shows that the topics are ok and echo shows that the image format is rgb8. However the preview does display neither images nor histograms. Also, the record frame button is greyed out - error says that is cannot subscribte to the camera topics. 
export type ImageTopic = { name: string; types: string[]; available: boolean };

export default function CalibrationTopicSelect({ label = "Camera image topic", value, topics, onChange, disabled = false, exclude = "" }: {
  label?: string; value: string; topics: ImageTopic[]; onChange: (topic: string) => void; disabled?: boolean; exclude?: string;
}) {
  const images = topics.filter((topic) => topic.types.includes("sensor_msgs/msg/Image"));
  return <label className="calibration-topic-select">{label}
    <select aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">Select an image topic</option>
      {value && !images.some((topic) => topic.name === value) && <option value={value}>{value} · unavailable</option>}
      {images.map((topic) => <option key={topic.name} value={topic.name} disabled={topic.name === exclude}>
        {topic.name}{!topic.available ? " · not discovered" : ""}
      </option>)}
    </select>
  </label>;
}

import { singleCalibrationModels, type IntrinsicReport } from "../api/backend";

const pixels = (value: number | undefined) => value === undefined ? "—" : value.toFixed(3);

export default function ReprojectionReport({ report }: { report: IntrinsicReport }) {
  const model = singleCalibrationModels.find((entry) => entry.id === report.distortion_model);
  return <div className="reprojection-report">
    {model && <p className="recorder-note">Result model: {model.label}</p>}
    <h3>Reprojection error across recorded images</h3>
    <p className="recorder-note">RMS: <strong>{pixels(report.rms_reprojection_error_px)} px</strong> · Mean: {pixels(report.mean_reprojection_error_px)} px · Max: {pixels(report.max_reprojection_error_px)} px</p>
    {report.total_frames !== undefined && <p className="recorder-note">Evaluated {report.used_frames} / {report.total_frames} recorded images · {report.points} detected corners · {report.skipped_frames ?? 0} skipped images</p>}
    <p className="recorder-note">Errors are measured in original image pixels on the calibration images. Images without enough corners cannot be evaluated. Inspect coverage and individual errors when comparing models.</p>
    {Boolean(report.image_errors?.length) && <details>
      <summary>Per-image errors ({report.image_errors?.length} images)</summary>
      <div className="reprojection-table-scroll" role="region" aria-label="Per-image reprojection errors" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Image</th><th scope="col">Corners</th><th scope="col">RMS (px)</th><th scope="col">Mean (px)</th><th scope="col">Max (px)</th></tr></thead>
          <tbody>{report.image_errors?.map((image) => <tr key={image.frame}>
            <th scope="row" title={image.file}>{image.file}</th><td>{image.points}</td>
            {image.status === "skipped" ? <td colSpan={3}>Skipped: {image.reason}</td> : <>
              <td>{pixels(image.rms_reprojection_error_px)}</td><td>{pixels(image.mean_reprojection_error_px)}</td><td>{pixels(image.max_reprojection_error_px)}</td>
            </>}
          </tr>)}</tbody>
        </table>
      </div>
    </details>}
  </div>;
}

"""Validate saved decoder evidence for structural replay; no quality scoring."""


def validate_candidate(candidate: dict, diagnostic: dict, report: dict) -> None:
    if (diagnostic.get("status") != "finished" or diagnostic.get("exitCode") not in (0, 2)
            or report.get("status") not in ("completed", "invalid-output")
            or report.get("scope") != "diagnostic-repetition-probe" or report.get("variant") != "8bit"):
        raise ValueError("Candidate must finish the complete cohort, including invalid pages")
    if (report.get("evaluatorSha256") != candidate["identities"]["generatedInference"]["sha256"]
            or diagnostic.get("probeSha256") != report["evaluatorSha256"]
            or diagnostic.get("launcherSha256") != candidate["identities"]["launcher"]["sha256"]
            or report.get("revision") != candidate["modelRevision"]
            or report.get("receiptSha256") != candidate["installationReceiptSha256"]):
        raise ValueError("Candidate implementation/model identity differs")
    settings = candidate["settings"]
    for key in ("temperature", "maxTokens", "enableThinking", "minPixels", "maxPixels", "seed",
                "repetitionPenalty", "repetitionContextSize"):
        if report["settings"].get(key) != settings[key]:
            raise ValueError(f"Candidate decoder setting differs: {key}")
    for key in ("promptSha256", "formattedPromptSha256", "eosTokenIds", "network"):
        if report.get(key) != settings[key]:
            raise ValueError(f"Candidate prompt/runtime setting differs: {key}")
    if [p["id"] for p in report["pages"]] != [p["id"] for p in candidate["pages"]]:
        raise ValueError("Candidate page denominator/order differs")
    for expected, actual in zip(candidate["pages"], report["pages"], strict=True):
        if expected["sha256"] != actual["sha256"]:
            raise ValueError("Candidate source image changed")
    valid = sum(p["valid"] is True for p in report["pages"])
    expected_status = "completed" if valid == len(report["pages"]) else "invalid-output"
    if (report["status"] != expected_status or diagnostic.get("inferenceStatus") != expected_status
            or diagnostic.get("validPages") != valid
            or diagnostic["exitCode"] != (0 if expected_status == "completed" else 2)):
        raise ValueError("Candidate completion accounting differs")

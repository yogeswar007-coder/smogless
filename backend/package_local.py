"""Export only local code and public demo inputs. Exclude credentials, caches and replays."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent.parent
INCLUDE = (
    "BACKEND.md", ".gitignore", ".env.example",
    "backend/README.md", "backend/local.py", "backend/smoke.py", "backend/package_local.py",
    "backend/requirements.txt", "backend/console.html", "backend/benchmark.py",
    "backend/api/*.py", "backend/air/*.py", "backend/routing/*.py", "backend/tests/test*.py",
    "backend/fixtures/request.json", "backend/fixtures/compare.json",
    "backend/fixtures/context.json", "backend/fixtures/synthetic.json",
    "docs/TEAM_HANDOFF.md", "docs/Member-1-Integration-Handoff.md", "docs/openapi.json", "docs/benchmark.json", "docs/swagger/index.html",
    "docs/swagger/*.gz", "docs/swagger/LICENSE", "docs/swagger/NOTICE",
    "docs/swagger/swagger-ui-bundle.js.LICENSE.txt",
)


def main():
    path = ROOT / "smogless-local.zip"
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as archive:
        for pattern in INCLUDE:
            files = sorted(ROOT.glob(pattern))
            if not files:
                raise FileNotFoundError(pattern)
            for file in files:
                if file.is_symlink() or not file.is_file():
                    raise ValueError(file)
                archive.write(file, Path("smogless-local") / file.relative_to(ROOT))
                if pattern == "BACKEND.md":
                    archive.write(file, "smogless-local/README.md")
    print(path)


if __name__ == "__main__":
    main()

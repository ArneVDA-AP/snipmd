use std::fs;
use std::ops::Deref;
use std::path::{Path, PathBuf};

/// A folder of its own for one test, removed when the test ends, also when it fails.
pub struct TempDir(PathBuf);

impl TempDir {
    /// `name` is unique within its test file: those tests run at the same time, in one process.
    pub fn new(name: &str) -> Self {
        let d = std::env::temp_dir().join(format!("snipmd-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        Self(d)
    }
}

impl Deref for TempDir {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl AsRef<Path> for TempDir {
    fn as_ref(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Every file and folder in `d`, by its name as stored.
#[allow(dead_code)] // each test file compiles this module for itself
pub fn names(d: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(d).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

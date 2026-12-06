use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::process::Command;

fn validate_vault_path(vault: &str) -> Result<(), String> {
    let p = std::path::Path::new(vault);
    if !p.is_absolute() {
        return Err("Vault path must be absolute".to_string());
    }
    Ok(())
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GitStatus {
    pub branch: String,
    pub changes: Vec<GitChange>,
    pub is_git_repo: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GitChange {
    pub status: String, // "M", "A", "D", "?", etc.
    pub path: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GitCommit {
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub date: String,
    pub message: String,
}

pub fn git_status(vault: String) -> Result<GitStatus, String> {
    validate_vault_path(&vault)?;
    let vault_path = Path::new(&vault);
    if !vault_path.is_dir() {
        return Err("Vault path is not a directory".into());
    }

    // Check if it's a git repo
    let rev_parse = Command::new("git")
        .args(["-C", &vault, "rev-parse", "--git-dir"])
        .output()
        .map_err(|e| format!("Failed to run git: {}", e))?;

    if !rev_parse.status.success() {
        return Ok(GitStatus {
            branch: String::new(),
            changes: vec![],
            is_git_repo: false,
        });
    }

    // Get current branch
    let branch_out = Command::new("git")
        .args(["-C", &vault, "rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .map_err(|e| e.to_string())?;
    let branch = String::from_utf8_lossy(&branch_out.stdout).trim().to_string();

    // Get status (porcelain v1)
    let status_out = Command::new("git")
        .args(["-C", &vault, "status", "--porcelain"])
        .output()
        .map_err(|e| e.to_string())?;
    let status_str = String::from_utf8_lossy(&status_out.stdout);

    let mut changes = Vec::new();
    for line in status_str.lines() {
        if line.len() < 3 {
            continue;
        }
        let xy = &line[0..2];
        let file_path = line[3..].to_string();
        // Use index status first, then working tree
        let status_char = if &xy[0..1] != " " && &xy[0..1] != "?" {
            xy[0..1].to_string()
        } else if &xy[1..2] != " " {
            xy[1..2].to_string()
        } else {
            "?".to_string()
        };
        // Untracked files show as "??"
        let display = if xy == "??" {
            "?".to_string()
        } else {
            status_char
        };
        changes.push(GitChange {
            status: display,
            path: file_path,
        });
    }

    Ok(GitStatus {
        branch,
        changes,
        is_git_repo: true,
    })
}

pub fn git_log(vault: String) -> Result<Vec<GitCommit>, String> {
    validate_vault_path(&vault)?;
    let out = Command::new("git")
        .args([
            "-C", &vault,
            "log",
            "--pretty=format:%H\x1f%h\x1f%an\x1f%ar\x1f%s",
            "-20",
        ])
        .output()
        .map_err(|e| format!("Failed to run git log: {}", e))?;

    if !out.status.success() {
        return Ok(vec![]);
    }

    let log_str = String::from_utf8_lossy(&out.stdout);
    let mut commits = Vec::new();
    for line in log_str.lines() {
        let parts: Vec<&str> = line.splitn(5, '\x1f').collect();
        if parts.len() == 5 {
            commits.push(GitCommit {
                hash: parts[0].to_string(),
                short_hash: parts[1].to_string(),
                author: parts[2].to_string(),
                date: parts[3].to_string(),
                message: parts[4].to_string(),
            });
        }
    }
    Ok(commits)
}

pub fn git_diff(vault: String, file_path: String) -> Result<String, String> {
    validate_vault_path(&vault)?;
    // Try staged diff first, then unstaged
    let staged = Command::new("git")
        .args(["-C", &vault, "diff", "--cached", "--", &file_path])
        .output()
        .map_err(|e| e.to_string())?;
    let staged_str = String::from_utf8_lossy(&staged.stdout).to_string();

    let unstaged = Command::new("git")
        .args(["-C", &vault, "diff", "--", &file_path])
        .output()
        .map_err(|e| e.to_string())?;
    let unstaged_str = String::from_utf8_lossy(&unstaged.stdout).to_string();

    let combined = format!("{}{}", staged_str, unstaged_str);
    if combined.trim().is_empty() {
        Ok("(no diff)".to_string())
    } else {
        Ok(combined)
    }
}

pub fn git_commit(vault: String, message: String) -> Result<String, String> {
    validate_vault_path(&vault)?;
    if message.trim().is_empty() {
        return Err("Commit message cannot be empty".into());
    }

    // Stage all changes
    let add = Command::new("git")
        .args(["-C", &vault, "add", "-A"])
        .output()
        .map_err(|e| e.to_string())?;
    if !add.status.success() {
        return Err(String::from_utf8_lossy(&add.stderr).to_string());
    }

    // Commit
    let commit = Command::new("git")
        .args(["-C", &vault, "commit", "-m", &message])
        .output()
        .map_err(|e| e.to_string())?;

    if commit.status.success() {
        Ok(String::from_utf8_lossy(&commit.stdout).trim().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&commit.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&commit.stdout).trim().to_string();
        // "nothing to commit" is not an error — surface it as a friendly message
        if stderr.contains("nothing to commit") || stdout.contains("nothing to commit") {
            Ok("Nothing to commit — working tree clean.".to_string())
        } else {
            Err(if stderr.is_empty() { stdout } else { stderr })
        }
    }
}

pub fn git_stage(vault: String, file_path: String) -> Result<String, String> {
    validate_vault_path(&vault)?;
    let out = Command::new("git")
        .args(["-C", &vault, "add", "--", &file_path])
        .output()
        .map_err(|e| format!("Failed to run git add: {}", e))?;

    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).to_string())
    }
}

pub fn git_unstage(vault: String, file_path: String) -> Result<String, String> {
    validate_vault_path(&vault)?;
    let out = Command::new("git")
        .args(["-C", &vault, "reset", "HEAD", "--", &file_path])
        .output()
        .map_err(|e| format!("Failed to run git reset: {}", e))?;

    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).to_string())
    }
}

pub fn git_file_log(vault: String, file_path: String) -> Result<Vec<GitCommit>, String> {
    validate_vault_path(&vault)?;
    let out = Command::new("git")
        .args([
            "-C", &vault,
            "log",
            "--pretty=format:%H\x1f%h\x1f%an\x1f%ar\x1f%s",
            "-20",
            "--follow",
            "--", &file_path,
        ])
        .output()
        .map_err(|e| format!("Failed to run git log: {}", e))?;

    if !out.status.success() {
        return Ok(vec![]);
    }

    let log_str = String::from_utf8_lossy(&out.stdout);
    let mut commits = Vec::new();
    for line in log_str.lines() {
        let parts: Vec<&str> = line.splitn(5, '\x1f').collect();
        if parts.len() == 5 {
            commits.push(GitCommit {
                hash: parts[0].to_string(),
                short_hash: parts[1].to_string(),
                author: parts[2].to_string(),
                date: parts[3].to_string(),
                message: parts[4].to_string(),
            });
        }
    }
    Ok(commits)
}

pub fn git_add_to_gitignore(vault: String, pattern: String) -> Result<(), String> {
    validate_vault_path(&vault)?;
    if pattern.contains('\n') || pattern.contains('\r') {
        return Err("Pattern must not contain newline characters".to_string());
    }
    let gitignore_path = Path::new(&vault).join(".gitignore");

    let existing = if gitignore_path.exists() {
        fs::read_to_string(&gitignore_path).map_err(|e| e.to_string())?
    } else {
        String::new()
    };

    // Check if pattern already exists
    if existing.lines().any(|line| line.trim() == pattern.trim()) {
        return Ok(());
    }

    // Append pattern with newline
    let mut new_content = existing;
    if !new_content.is_empty() && !new_content.ends_with('\n') {
        new_content.push('\n');
    }
    new_content.push_str(pattern.trim());
    new_content.push('\n');

    fs::write(&gitignore_path, new_content).map_err(|e| e.to_string())
}

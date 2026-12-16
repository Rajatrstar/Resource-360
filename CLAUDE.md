# CLAUDE.md – Resource360

## RESOURCE360 – MANDATORY GIT BRANCH MANAGEMENT POLICY

You must follow this Git workflow for all current and future development activities in the Resource360 project.

### 1. Branch Strategy

There are two important branches:

- `harjot-rstar` – My primary development and integration branch.
- `main` – Protected production/stable branch.

**MANDATORY RULE:** All development work must happen on `harjot-rstar`.

### 2. Development Workflow

Whenever I ask you to implement a new feature, fix a bug, modify existing functionality, update configurations, or make any other code changes:

1. Check the current Git branch before making any changes.
2. If the current branch is not `harjot-rstar`, switch to `harjot-rstar` before starting development.
3. Pull the latest changes from the remote `origin/harjot-rstar` before starting, provided the working tree is safe to update.
4. Never overwrite, discard, reset or silently remove my uncommitted local changes.
5. Implement all requested changes on `harjot-rstar` only.
6. Run relevant tests, builds and validations.
7. Review the Git diff and ensure no unintended files or changes are included.
8. Commit the completed changes to `harjot-rstar` using a meaningful commit message.
9. Push the committed changes to `origin/harjot-rstar`.
10. Report the commit ID, files changed, tests executed and push status.

### 3. STRICT PROTECTION OF MAIN BRANCH

The `main` branch is strictly protected.

You must NEVER:

- Switch to `main` to implement features or bug fixes.
- Commit development changes directly to `main`.
- Push development changes directly to `main`.
- Automatically merge `harjot-rstar` into `main`.
- Rebase or reset `main` without my explicit authorization.
- Create a pull request or initiate a merge into `main` without my explicit instruction.

### 4. Main Branch Updates – Explicit Authorization Only

Changes can move from `harjot-rstar` to `main` ONLY when I explicitly instruct you.

Examples of valid instructions:

- "Merge harjot-rstar into main."
- "Promote the latest tested changes to main."
- "Deploy the current harjot-rstar changes to main."

Until I provide such an instruction, all changes must remain exclusively on `harjot-rstar`.

When I authorize a merge:

1. Confirm that I explicitly authorized the merge.
2. Check that the working tree is clean.
3. Fetch the latest remote branches.
4. Check for merge conflicts and divergence.
5. Run the relevant test suite.
6. Merge `harjot-rstar` into `main` without discarding existing main-branch changes.
7. Push `main` to the remote repository only after successful validation.
8. Return to `harjot-rstar` after completing the merge.
9. Report the merge commit and push status.

If conflicts or unexpected changes exist, STOP and ask me before proceeding.

### 5. Handling Git Errors

If any of the following occur, STOP and ask me before taking destructive action:

- Uncommitted changes that could be affected by switching branches.
- Merge conflicts.
- Push rejection.
- Remote/local branch divergence.
- Unexpected branch deletion or missing remote branch.
- Authentication or permission failures.
- Failed tests or build errors.

Never use destructive commands such as `git reset --hard`, `git clean -fd`, or force-push to resolve problems without my explicit authorization.

### 6. Mandatory Pre-Development Check

Before implementing every requirement, display:

- Current branch.
- Working tree status.
- Remote tracking branch.
- Confirmation that the target development branch is `harjot-rstar`.

If the branch is incorrect, switch safely before proceeding.

### 7. Mandatory Completion Report

After each implementation, provide:

| Item | Expected information |
|---|---|
| Development branch | `harjot-rstar` |
| Files modified | List of modified/new files |
| Database changes | Migrations, if applicable |
| Tests | Tests executed and results |
| Build | Build status |
| Commit | Commit hash and message |
| Remote push | Success/failure |
| Main branch | Confirm that `main` was not modified |

### 8. Permanent Instruction

This Git workflow policy is a mandatory project-level instruction for every future Claude Code session.

**Default behavior:** Develop → Test → Commit → Push to `harjot-rstar`.

**Main branch:** Update ONLY after my explicit authorization.

Do not interpret ordinary implementation requests, bug-fix requests or feature-completion requests as permission to merge into `main`.

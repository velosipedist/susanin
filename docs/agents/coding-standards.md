# Libraries
The end goal: reduce the maintenance surface as much as possible without sacrificing flexibility.

For tasks requiring adding some dedicated tools (like parsing/formatting texts, interact with Console UI), investigate possible readymade library solutions. 

## Example
For Deepseek API and Jev API interactions look for a library developed by Tanstack. 
Consider looking for such replacements while refactoring existing code as well.

## Library Criteria
Prefer libraries having up-to-date codebase (not more than 2 months of missing activity), bringing minimum extra maintenance costs. 

# Solution verification

Never leave code unverified upon implementation. 

## Example
Create a client for DeepSeek API.

Verify it calls actual API with at least minimal success rate: no 400 errors, credentials mistakes.

# Version control

## Commits

Don't include files changed summary into a commit message. It is always accessible from git itself and could diverge with actual commit on later amendments.

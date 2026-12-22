import { fileURLToPath } from "url";
import { dirname, join } from "path";
import fs from "fs";
import { exec } from "child_process";
import { hrtime } from "process";
import config from "../../config/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const executePythonCode = async (sourceCode, input, testId) => {
  const executionId = `exec_${testId}_${Date.now()}`;
  const executionDirectory = `/sandbox/${executionId}`;

  return new Promise((resolve, reject) => {
    try {
      const LOCAL_WORKSPACE = join(
        __dirname,
        "..",
        "..",
        "workers",
        "python-worker",
        executionId
      );

      const PYTHON_WORKER_PATH = join(LOCAL_WORKSPACE, "NeoCode.py");
      const INPUT_FILE_PATH = join(LOCAL_WORKSPACE, "input.txt");

      const SECURITY_HEADER = `
DISALLOWED_MODULES = {"os", "sys", "subprocess", "shutil", "resource", "socket", "ctypes"}
import builtins
_real_import = builtins.__import__
def secure_import(name, *args, **kwargs):
    if name in DISALLOWED_MODULES:
        raise ImportError(f"Usage of '{name}' is restricted.")
    return _real_import(name, *args, **kwargs)
builtins.__import__ = secure_import
      `;

      const securedCode = SECURITY_HEADER + "\n\n" + sourceCode;

      fs.mkdirSync(LOCAL_WORKSPACE, { recursive: true });
      fs.writeFileSync(PYTHON_WORKER_PATH, securedCode, "utf-8");
      fs.writeFileSync(INPUT_FILE_PATH, input, "utf-8");

      const startTime = hrtime();

      const execAsync = (command, options = {}) =>
        new Promise((resolve, reject) => {
          exec(command, options, (error, stdout, stderr) => {
            if (error) {
              reject(Object.assign(error, { stdout, stderr }));
              return;
            }

            resolve({ stdout, stderr });
          });
        });

      const waitForContainerRunning = async (containerName, timeoutMs = 8000) => {
        const deadline = Date.now() + timeoutMs;

        while (Date.now() < deadline) {
          try {
            const { stdout } = await execAsync(`docker inspect -f "{{.State.Running}}" ${containerName}`);
            if ((stdout || "").trim() === "true") {
              return true;
            }
          } catch {
            // Keep polling.
          }

          await new Promise((resolve) => setTimeout(resolve, 250));
        }

        return false;
      };

      const ensureContainerReady = async (containerName) => {
        try {
          const { stdout: imageStdout } = await execAsync(`docker inspect -f "{{.Config.Image}}" ${containerName}`);
          const imageName = (imageStdout || "").trim();
          if (!imageName) {
            return false;
          }

          try {
            await execAsync(`docker rm -f ${containerName}`);
          } catch {
            // Ignore removal errors.
          }

          await execAsync(`docker run -d --name ${containerName} ${imageName} tail -f /dev/null`);
          return await waitForContainerRunning(containerName, 5000);
        } catch {
          return false;
        }
      };

      const copyAndRun = () => {
        // Copy files and execute
        exec(
          `docker exec ${config.PYTHON_CONTAINER_NAME} mkdir -p ${executionDirectory} && docker cp ${PYTHON_WORKER_PATH} ${config.PYTHON_CONTAINER_NAME}:/${executionDirectory}/NeoCode.py && docker cp ${INPUT_FILE_PATH} ${config.PYTHON_CONTAINER_NAME}:/${executionDirectory}/input.txt`,
          (copyError) => {
            if (copyError) {
              fs.rmSync(LOCAL_WORKSPACE, { recursive: true, force: true });
              return reject({
                success: false,
                message: "Failed to copy files to container",
              });
            }

            exec(
              `docker exec -i ${config.PYTHON_CONTAINER_NAME} sh -c "timeout 3 python3 /${executionDirectory}/NeoCode.py < /${executionDirectory}/input.txt"`,
              { timeout: 4000 },
              (error, stdout, stderr) => {
                const endTime = hrtime(startTime);
                const executionTime = `${
                  (endTime[0] * 1e9 + endTime[1]) / 1e6
                } ms`;

                exec(
                  `docker exec ${config.PYTHON_CONTAINER_NAME} rm -rf ${executionDirectory}`,
                  () => {
                    fs.rmSync(LOCAL_WORKSPACE, {
                      recursive: true,
                      force: true,
                    });

                    if (error) {
                      // TLE detection
                      if (
                        error.code === 124 ||
                        error.killed ||
                        stderr.includes("Command terminated") ||
                        stderr.includes("timed out")
                      ) {
                        return resolve({
                          success: false,
                          message: "Time Limit Exceeded",
                          error: "Time Limit Exceeded",
                          executionTime,
                        });
                      }

                      // Runtime Error
                      return resolve({
                        success: false,
                        message: "Runtime Error",
                        error: stderr || error.message,
                        executionTime,
                      });
                    }

                    // Successful Execution
                    return resolve({
                      success: true,
                      output: stdout.trimEnd(),
                      executionTime,
                    });
                  }
                );
              }
            );
          }
        );
      };

      // Search for the python container configured in env
      exec(
        `docker ps -q --filter "name=${config.PYTHON_CONTAINER_NAME}"`,
        (psError, psStdout) => {
          if (psError) {
            return reject({
              success: false,
              message: "Failed to check Docker container",
            });
          }

          ensureContainerReady(config.PYTHON_CONTAINER_NAME)
            .then((ready) => {
              if (!ready) {
                return reject({
                  success: false,
                  message: `Container ${config.PYTHON_CONTAINER_NAME} is not running`,
                });
              }

              copyAndRun();
            })
            .catch(() => {
              return reject({
                success: false,
                message: "Failed to prepare Docker container",
              });
            });
        }
      );
    } catch (error) {
      reject({
        success: false,
        message: "Internal Server Error",
        error: error.message,
      });
    }
  });
};

export default executePythonCode;

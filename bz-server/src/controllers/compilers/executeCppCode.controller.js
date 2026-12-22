import { fileURLToPath } from "url";
import { dirname, join } from "path";
import fs from "fs";
import { exec } from "child_process";
import { hrtime } from "process";
import config from "../../config/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const executeCppCode = async (sourceCode, input, testId) => {
  const executionId = `exec_${testId}_${Date.now()}`;
  const executionDirectory = `/sandbox/${executionId}`;

  return new Promise((resolve, reject) => {
    try {
      const LOCAL_WORKSPACE = join(
        __dirname,
        "..",
        "..",
        "workers",
        "cpp-worker",
        executionId
      );
      const LOCAL_CPP_FILE = join(LOCAL_WORKSPACE, "NeoCode.cpp");
      const LOCAL_INPUT_FILE = join(LOCAL_WORKSPACE, "input.txt");

      // Create local workspace for this execution
      fs.mkdirSync(LOCAL_WORKSPACE, { recursive: true });
      fs.writeFileSync(LOCAL_CPP_FILE, sourceCode, "utf-8");
      fs.writeFileSync(LOCAL_INPUT_FILE, input, "utf-8");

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
        // Create isolated workspace inside container and copy files
        exec(
          `docker exec ${config.CPP_CONTAINER_NAME} mkdir -p ${executionDirectory} && docker cp ${LOCAL_CPP_FILE} ${config.CPP_CONTAINER_NAME}:${executionDirectory}/NeoCode.cpp && docker cp ${LOCAL_INPUT_FILE} ${config.CPP_CONTAINER_NAME}:${executionDirectory}/input.txt`,
          (copyError) => {
            if (copyError) {
              console.error("File copy error: ", copyError);

              fs.rmSync(LOCAL_WORKSPACE, {
                recursive: true,
                force: true,
              });

              return reject({
                success: false,
                message: "Failed to copy files to container",
              });
            }

            // Compile and execute inside isolated directory
            exec(
              `docker exec -i ${config.CPP_CONTAINER_NAME} sh -c "g++ ${executionDirectory}/NeoCode.cpp -o ${executionDirectory}/NeoCode.out && ${executionDirectory}/NeoCode.out < ${executionDirectory}/input.txt"`,
              { timeout: 4000 },
              (error, stdout, stderr) => {
                const endTime = hrtime(startTime);
                const executionTime = `${
                  (endTime[0] * 1e9 + endTime[1]) / 1e6
                } ms`;

                // Clean up
                exec(
                  `docker exec ${config.CPP_CONTAINER_NAME} rm -rf ${executionDirectory}`,
                  () => {
                    fs.rmSync(LOCAL_WORKSPACE, {
                      recursive: true,
                      force: true,
                    });

                    if (error) {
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

                      return resolve({
                        success: false,
                        message: "Runtime Error",
                        error: stderr || error.message,
                        executionTime,
                      });
                    }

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

      exec(
        `docker ps -q --filter "name=${config.CPP_CONTAINER_NAME}"`,
        (psError, psStdout) => {
          if (psError) {
            console.error("Docker ps error:", psError);
            return reject({
              success: false,
              message: "Failed to check Docker container",
            });
          }

          ensureContainerReady(config.CPP_CONTAINER_NAME)
            .then((ready) => {
              if (!ready) {
                return reject({
                  success: false,
                  message: `Container ${config.CPP_CONTAINER_NAME} is not running`,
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
      console.error("File write error:", error);
      reject({ success: false, message: "Internal Server Error" });
    }
  });
};

export default executeCppCode;

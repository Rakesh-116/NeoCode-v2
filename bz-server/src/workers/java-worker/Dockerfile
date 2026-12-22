# Use a specific version of OpenJDK as the base image
FROM eclipse-temurin:17-jdk-jammy

# Set the working directory
WORKDIR /app

# Keep the container alive so the backend can copy/execute files into it on demand.
CMD ["tail", "-f", "/dev/null"]

# Copy only necessary files
# COPY NeoCode.java /app

# # Compile the Java file
# RUN javac NeoCode.java

# # Specify the command to run the Java application
# CMD ["java", "NeoCode"]

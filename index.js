require("dotenv").config();
const express = require("express");
const cors = require("cors");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const stripe = require("stripe")(process.env.STRIPE_SECRET);

const app = express();
const port = process.env.PORT || 3000;

app.use(cors({
  origin: ["http://localhost:5173"],
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true,
}));
app.use(express.json());


// root route
app.get("/", (req, res) => {
  res.send({ status: "ok", message: "Zap-shift API running" });
});

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.acmy9ks.mongodb.net/?retryWrites=true&w=majority`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    await client.connect();
    const db = client.db("zap-shift-db");
    const parcelsCollection = db.collection("parcels");

    // GET /parcels?email=...
    app.get("/parcels", async (req, res) => {
      try {
        const { email } = req.query;
        const query = email ? { SenderEmail: email } : {};
        const result = await parcelsCollection
          .find(query)
          .sort({ createdAt: -1 })
          .toArray();
        res.status(200).send(result);
      } catch (err) {
        console.error("GET /parcels error:", err);
        res.status(500).send({ error: "Failed to fetch parcels" });
      }
    });

    // GET single parcel with normalization
    app.get("/parcels/:id", async (req, res) => {
      try {
        const id = req.params.id;
        let query;
        try {
          query = { _id: new ObjectId(id) };
        } catch (e) {
          // if id is not a valid ObjectId, try string match
          query = { _id: id };
        }

        const parcel = await parcelsCollection.findOne(query);
        if (!parcel)
          return res.status(404).send({ message: "Parcel not found" });

        // Normalize parcelName so client can always use parcel.parcelName
        const normalized = {
          ...parcel,
          parcelName: parcel.parcelName || parcel.ParcelName || null,
        };

        res.status(200).send(normalized);
      } catch (err) {
        console.error("GET /parcels/:id error:", err);
        res.status(500).send({ error: "Failed to fetch parcel" });
      }
    });

    // POST /parcels
    app.post("/parcels", async (req, res) => {
      try {
        const parcel = req.body || {};
        parcel.createdAt = new Date();
        // optional: ensure consistent parcelName field if client sends ParcelName
        if (!parcel.parcelName && parcel.ParcelName)
          parcel.parcelName = parcel.ParcelName;

        const result = await parcelsCollection.insertOne(parcel);
        res.status(201).send(result);
      } catch (err) {
        console.error("POST /parcels error:", err);
        res.status(500).send({ error: "Failed to create parcel" });
      }
    });

    // DELETE /parcels/:id
    app.delete("/parcels/:id", async (req, res) => {
      try {
        const id = req.params.id;
        let query;
        try {
          query = { _id: new ObjectId(id) };
        } catch (e) {
          query = { _id: id };
        }
        const result = await parcelsCollection.deleteOne(query);
        res.status(200).send(result);
      } catch (err) {
        console.error("DELETE /parcels/:id error:", err);
        res.status(500).send({ error: "Failed to delete parcel" });
      }
    });
    // payment related apis
    app.post("/payment-checkout-session", async (req, res) => {
      const paymentInfo = req.body;
      const amount = parseInt(paymentInfo.cost) * 100;
      const session = await stripe.checkout.sessions.create({
        line_items: [
          {
            price_data: {
              currency: "usd",
              unit_amount: amount,
              product_data: {
                name: `please pay for: ${paymentInfo.parcelName}`,
              },
            },
            quantity: 1,
          },
        ],
        mode: "payment",
        metadata: {
          parcelId: paymentInfo.parcelId,
        },
        customer_email: paymentInfo.SenderEmail,
        success_url: `${process.env.SITE_DOMAIN}/dashboard/payment-success?success_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${process.env.SITE_DOMAIN}/dashboard/payment-cancelled`,
      });
      res.send({ url: session.url });
    });

    // Stripe: create checkout session
    app.post("/create-checkout-session", async (req, res) => {
      try {
        const paymentInfo = req.body || {};
        // cost might be number or string; parse safely
        const amount = parseInt(paymentInfo.cost ?? 0, 10) * 100;

        const session = await stripe.checkout.sessions.create({
          payment_method_types: ["card"],
          line_items: [
            {
              price_data: {
                currency: "USD",
                unit_amount: amount,
                product_data: {
                  name:
                    paymentInfo.parcelName ||
                    paymentInfo.ParcelName ||
                    "Parcel Payment",
                },
              },
              quantity: 1,
            },
          ],
          customer_email: paymentInfo.SenderEmail,
          mode: "payment",
          metadata: {
            parcelId: paymentInfo.parcelId || paymentInfo._id || "",
          },
          success_url: `${process.env.SITE_DOMAIN}/dashboard/payment-success`,
          cancel_url: `${process.env.SITE_DOMAIN}/dashboard/payment-cancelled`,
        });

        // return url to client
        res.status(200).send({ url: session.url });
      } catch (err) {
        console.error("create-checkout-session error:", err);
        res.status(500).send({ error: "Failed to create checkout session" });
      }
    });

    app.patch("/payment-success", async (req, res) => {
      try {
        const sessionId = req.query.success_id;
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        console.log("session retrieve", session);
        if (session.payment_status === "paid") {
          const id = session.metadata.parcelId;
          const query = { _id: new ObjectId(id) };
          const update = {
            $set: {
              paymentStatus: "paid",
            },
          };
          const result = await parcelsCollection.updateOne(query, update);
          res.send(result);
        }

        res.send({ success: false });
      } catch (error) {
        console.error(error);
        res.status(500).send({ error: error.message });
      }
    });

    console.log("MongoDB connected successfully!");
  } catch (err) {
    console.error("Failed to connect to MongoDB:", err);
    process.exit(1);
  }
}
run().catch((e) => {
  console.error(e);
  process.exit(1);
});

app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
